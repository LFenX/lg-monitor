package ink.lfen.lgmon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.UnknownHostException

class LocalDnsProxyTest {

    private fun buildDnsQuery(id: Int, host: String, qtype: Int): ByteArray {
        val out = ByteArrayOutputStream()
        out.write((id ushr 8) and 0xFF); out.write(id and 0xFF)
        out.write(0x01); out.write(0x00) // RD=1
        out.write(0x00); out.write(0x01) // QDCOUNT=1
        out.write(0); out.write(0); out.write(0); out.write(0); out.write(0); out.write(0)
        for (label in host.split('.')) {
            val bytes = label.toByteArray(Charsets.US_ASCII)
            out.write(bytes.size)
            out.write(bytes)
        }
        out.write(0)
        out.write((qtype ushr 8) and 0xFF); out.write(qtype and 0xFF)
        out.write(0x00); out.write(0x01) // IN
        return out.toByteArray()
    }

    @Test
    fun parsesAndEncodesIPv4Response() {
        val req = buildDnsQuery(0x1234, "sync.lfen.ink", 1)
        val parsed = LocalDnsProxy.parseQuery(req)
        assertNotNull(parsed)
        assertEquals(0x1234, parsed!!.id)
        assertEquals("sync.lfen.ink", parsed.qname)
        assertEquals(1, parsed.qtype)

        val resp = LocalDnsProxy.buildResponse(req) {
            arrayOf(InetAddress.getByAddress(byteArrayOf(104, 21, 10, 5)))
        }
        assertNotNull(resp)
        val bytes = resp!!
        assertEquals(0x12, bytes[0].toInt() and 0xFF)
        assertEquals(0x34, bytes[1].toInt() and 0xFF)
        assertEquals(0, bytes[3].toInt() and 0x0F) // RCODE NOERROR
        assertEquals(1, ((bytes[6].toInt() and 0xFF) shl 8) or (bytes[7].toInt() and 0xFF)) // ANCOUNT=1
        // Last 4 bytes must be the IPv4 RDATA.
        assertEquals(104, bytes[bytes.size - 4].toInt() and 0xFF)
        assertEquals(21, bytes[bytes.size - 3].toInt() and 0xFF)
        assertEquals(10, bytes[bytes.size - 2].toInt() and 0xFF)
        assertEquals(5, bytes[bytes.size - 1].toInt() and 0xFF)
    }

    @Test
    fun returnsNoDataForAAAAOnIPv4OnlyHost() {
        val req = buildDnsQuery(0x55AA, "ipv4.example.test", 28)
        val resp = LocalDnsProxy.buildResponse(req) {
            arrayOf(InetAddress.getByAddress(byteArrayOf(192.toByte(), 168.toByte(), 1, 10)))
        }
        assertNotNull(resp)
        val bytes = resp!!
        assertEquals(0, bytes[3].toInt() and 0x0F) // NOERROR, NOT NXDOMAIN
        assertEquals(0, ((bytes[6].toInt() and 0xFF) shl 8) or (bytes[7].toInt() and 0xFF)) // ANCOUNT=0
    }

    @Test
    fun returnsNxDomainOnUnknownHost() {
        val req = buildDnsQuery(0x7777, "nonexistent.invalid", 1)
        val resp = LocalDnsProxy.buildResponse(req) {
            throw UnknownHostException("no such host")
        }
        assertNotNull(resp)
        assertEquals(3, resp!![3].toInt() and 0x0F) // RCODE NXDOMAIN
    }

    @Test
    fun ignoresTruncatedPackets() {
        assertNull(LocalDnsProxy.parseQuery(byteArrayOf(1, 2, 3)))
    }
}
