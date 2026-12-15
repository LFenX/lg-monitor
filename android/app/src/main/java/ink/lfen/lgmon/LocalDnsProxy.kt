package ink.lfen.lgmon

import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight loopback UDP DNS server backed by Android's native InetAddress resolver.
 * Because pure-Go Linux binaries cannot read /etc/resolv.conf on Android, routing Go's
 * net.DefaultResolver through this proxy gives seamless Wi-Fi, 5G, IPv6 NAT64, Private DNS,
 * VPN, and Tailscale MagicDNS resolution across all network switches.
 */
class LocalDnsProxy(
    private val resolver: (String) -> Array<InetAddress> = { host -> InetAddress.getAllByName(host) },
) {
    private val running = AtomicBoolean(false)
    private var socket: DatagramSocket? = null
    private var workerPool: ExecutorService? = null
    private var listenThread: Thread? = null

    val port: Int
        get() = socket?.localPort ?: 0

    val address: String
        get() = if (port > 0) "127.0.0.1:$port" else ""

    fun start(): Int {
        if (!running.compareAndSet(false, true)) return port
        val sock = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))
        socket = sock
        val pool = Executors.newCachedThreadPool { r ->
            Thread(r, "lgmon-dns-worker").apply { isDaemon = true }
        }
        workerPool = pool
        val thread = Thread({
            val buf = ByteArray(1500)
            while (running.get() && !sock.isClosed) {
                try {
                    val packet = DatagramPacket(buf, buf.size)
                    sock.receive(packet)
                    val reqBytes = packet.data.copyOf(packet.length)
                    val clientAddr = packet.address
                    val clientPort = packet.port
                    pool.execute {
                        val resp = buildResponse(reqBytes, resolver)
                        if (resp != null && !sock.isClosed) {
                            runCatching {
                                sock.send(DatagramPacket(resp, resp.size, clientAddr, clientPort))
                            }
                        }
                    }
                } catch (_: Exception) {
                    if (!running.get()) break
                }
            }
        }, "lgmon-dns-loop").apply { isDaemon = true }
        listenThread = thread
        thread.start()
        return sock.localPort
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        runCatching { socket?.close() }
        socket = null
        workerPool?.shutdownNow()
        workerPool = null
        listenThread = null
    }

    companion object {
        private const val TYPE_A = 1
        private const val TYPE_AAAA = 28
        private const val TYPE_ANY = 255
        private const val CLASS_IN = 1
        private const val RCODE_NOERROR = 0
        private const val RCODE_FORMERR = 1
        private const val RCODE_SERVFAIL = 2
        private const val RCODE_NXDOMAIN = 3

        internal data class ParsedQuery(
            val id: Int,
            val rdFlag: Boolean,
            val qname: String,
            val qtype: Int,
            val qclass: Int,
            val questionEnd: Int,
        )

        internal fun parseQuery(packet: ByteArray): ParsedQuery? {
            if (packet.size < 12) return null
            val id = ((packet[0].toInt() and 0xFF) shl 8) or (packet[1].toInt() and 0xFF)
            val flags = ((packet[2].toInt() and 0xFF) shl 8) or (packet[3].toInt() and 0xFF)
            val qr = (flags ushr 15) and 1
            if (qr != 0) return null // Ignore responses.
            val qdCount = ((packet[4].toInt() and 0xFF) shl 8) or (packet[5].toInt() and 0xFF)
            if (qdCount < 1) return null

            var pos = 12
            val labels = mutableListOf<String>()
            var safety = 0
            while (pos < packet.size && safety++ < 128) {
                val len = packet[pos].toInt() and 0xFF
                if (len == 0) {
                    pos++
                    break
                }
                if ((len and 0xC0) != 0) return null // Compression not expected in query QNAME.
                pos++
                if (pos + len > packet.size) return null
                labels += String(packet, pos, len, Charsets.US_ASCII)
                pos += len
            }
            if (pos + 4 > packet.size) return null
            val qtype = ((packet[pos].toInt() and 0xFF) shl 8) or (packet[pos + 1].toInt() and 0xFF)
            val qclass = ((packet[pos + 2].toInt() and 0xFF) shl 8) or (packet[pos + 3].toInt() and 0xFF)
            val qEnd = pos + 4
            val rd = ((flags ushr 8) and 1) == 1
            return ParsedQuery(id, rd, labels.joinToString("."), qtype, qclass, qEnd)
        }

        internal fun buildResponse(
            request: ByteArray,
            resolver: (String) -> Array<InetAddress>,
        ): ByteArray? {
            val q = parseQuery(request) ?: return null
            val questionBytes = request.copyOfRange(12, q.questionEnd)

            if (q.qname.isEmpty() || q.qclass != CLASS_IN) {
                return encodePacket(q.id, q.rdFlag, RCODE_FORMERR, questionBytes, emptyList())
            }

            // Unsupported RR types (SRV, TXT, etc.) return clean NOERROR/NODATA so callers don't treat host as NXDOMAIN.
            if (q.qtype != TYPE_A && q.qtype != TYPE_AAAA && q.qtype != TYPE_ANY) {
                return encodePacket(q.id, q.rdFlag, RCODE_NOERROR, questionBytes, emptyList())
            }

            val resolved: Array<InetAddress> = try {
                resolver(q.qname)
            } catch (_: UnknownHostException) {
                return encodePacket(q.id, q.rdFlag, RCODE_NXDOMAIN, questionBytes, emptyList())
            } catch (_: Exception) {
                return encodePacket(q.id, q.rdFlag, RCODE_SERVFAIL, questionBytes, emptyList())
            }

            val answers = resolved.filter { addr ->
                when (q.qtype) {
                    TYPE_A -> addr is Inet4Address
                    TYPE_AAAA -> addr is Inet6Address
                    TYPE_ANY -> addr is Inet4Address || addr is Inet6Address
                    else -> false
                }
            }.take(16)

            // Valid host with no matching address family returns NOERROR + 0 answers (NODATA).
            return encodePacket(q.id, q.rdFlag, RCODE_NOERROR, questionBytes, answers)
        }

        private fun encodePacket(
            id: Int,
            rd: Boolean,
            rcode: Int,
            question: ByteArray,
            answers: List<InetAddress>,
        ): ByteArray {
            val out = ByteArrayOutputStream(12 + question.size + answers.size * 28)
            // Header: ID
            out.write((id ushr 8) and 0xFF)
            out.write(id and 0xFF)
            // Flags: QR=1, Opcode=0, AA=0, TC=0, RD=rd, RA=1, Z=0, RCODE=rcode
            val flagHi = 0x80 or (if (rd) 0x01 else 0x00)
            val flagLo = 0x80 or (rcode and 0x0F)
            out.write(flagHi)
            out.write(flagLo)
            // QDCOUNT = 1
            out.write(0)
            out.write(1)
            // ANCOUNT
            out.write((answers.size ushr 8) and 0xFF)
            out.write(answers.size and 0xFF)
            // NSCOUNT = 0, ARCOUNT = 0
            out.write(0); out.write(0); out.write(0); out.write(0)
            // Question section
            out.write(question)
            // Answer records
            for (addr in answers) {
                val raw = addr.address
                val rtype = if (raw.size == 4) TYPE_A else TYPE_AAAA
                out.write(0xC0); out.write(0x0C) // Pointer to QNAME at offset 12
                out.write((rtype ushr 8) and 0xFF); out.write(rtype and 0xFF)
                out.write(0x00); out.write(CLASS_IN)
                // TTL = 60s
                out.write(0); out.write(0); out.write(0); out.write(60)
                out.write((raw.size ushr 8) and 0xFF); out.write(raw.size and 0xFF)
                out.write(raw)
            }
            return out.toByteArray()
        }
    }
}
