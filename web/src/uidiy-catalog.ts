/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { MessageKey } from './i18n'
import type {
  AccentPresetId,
  BackgroundPresetId,
  ButtonColorMode,
  ButtonShapeId,
  ButtonStyleCategory,
  ButtonStyleId,
  CanvasAuroraId,
  CanvasTextureId,
  CardStripId,
  CardStyleId,
  ControlStyleId,
  DensityId,
  ElevationId,
  FontFamilyId,
  InkToneId,
  InputStyleId,
  MotionId,
  NavStyleId,
  PresetMood,
  RadiusId,
  ShellStyleId,
  TabStyleId,
  TableStyleId,
  TagShapeId,
  TagStyleId,
} from './uidiy-theme'
import type { CanvasIntensity, GradientAngle, HarmonyMode } from './uidiy-color'

export const UIDIY_ACCENT_KEY: Record<AccentPresetId, MessageKey> = {
  terracotta: 'ucAccentTerracotta',
  ocean: 'ucAccentOcean',
  forest: 'ucAccentForest',
  indigo: 'ucAccentIndigo',
  amber: 'ucAccentAmber',
  violet: 'ucAccentViolet',
  coral: 'ucAccentCoral',
  rose: 'ucAccentRose',
  teal: 'ucAccentTeal',
  slate: 'ucAccentSlate',
  cobalt: 'ucAccentCobalt',
  emerald: 'ucAccentEmerald',
  crimson: 'ucAccentCrimson',
  plum: 'ucAccentPlum',
  bronze: 'ucAccentBronze',
  cyan: 'ucAccentCyan',
}

export const UIDIY_BG_KEYS: Record<BackgroundPresetId, { label: MessageKey; hint: MessageKey }> = {
  paper: { label: 'ucBgPaper', hint: 'ucBgPaperHint' },
  moon: { label: 'ucBgMoon', hint: 'ucBgMoonHint' },
  cloud: { label: 'ucBgCloud', hint: 'ucBgCloudHint' },
  mist: { label: 'ucBgMist', hint: 'ucBgMistHint' },
  lavender: { label: 'ucBgLavender', hint: 'ucBgLavenderHint' },
  blossom: { label: 'ucBgBlossom', hint: 'ucBgBlossomHint' },
  peach: { label: 'ucBgPeach', hint: 'ucBgPeachHint' },
  mint: { label: 'ucBgMint', hint: 'ucBgMintHint' },
  sage: { label: 'ucBgSage', hint: 'ucBgSageHint' },
  fjord: { label: 'ucBgFjord', hint: 'ucBgFjordHint' },
  sand: { label: 'ucBgSand', hint: 'ucBgSandHint' },
  obsidian: { label: 'ucBgObsidian', hint: 'ucBgObsidianHint' },
  matcha: { label: 'ucBgMatcha', hint: 'ucBgMatchaHint' },
  ivory: { label: 'ucBgIvory', hint: 'ucBgIvoryHint' },
  twilight: { label: 'ucBgTwilight', hint: 'ucBgTwilightHint' },
  espresso: { label: 'ucBgEspresso', hint: 'ucBgEspressoHint' },
}

export const UIDIY_SHELL_KEYS: Record<ShellStyleId, { label: MessageKey; hint: MessageKey }> = {
  classic: { label: 'ucShellClassic', hint: 'ucShellClassicHint' },
  glass: { label: 'ucShellGlass', hint: 'ucShellGlassHint' },
  tinted: { label: 'ucShellTinted', hint: 'ucShellTintedHint' },
  floating: { label: 'ucShellFloating', hint: 'ucShellFloatingHint' },
  'dock-island': { label: 'ucShellDockIsland', hint: 'ucShellDockIslandHint' },
  'minimal-line': { label: 'ucShellMinimalLine', hint: 'ucShellMinimalLineHint' },
  studio: { label: 'ucShellStudio', hint: 'ucShellStudioHint' },
  'accent-bar': { label: 'ucShellAccentBar', hint: 'ucShellAccentBarHint' },
  'neon-frame': { label: 'ucShellNeonFrame', hint: 'ucShellNeonFrameHint' },
  'gradient-rail': { label: 'ucShellGradientRail', hint: 'ucShellGradientRailHint' },
}

export const UIDIY_AURORA_KEYS: Record<CanvasAuroraId, { label: MessageKey; hint: MessageKey }> = {
  off: { label: 'ucAuroraOff', hint: 'ucAuroraOffHint' },
  flowing: { label: 'ucAuroraFlowing', hint: 'ucAuroraFlowingHint' },
  still: { label: 'ucAuroraStill', hint: 'ucAuroraStillHint' },
  spotlight: { label: 'ucAuroraSpotlight', hint: 'ucAuroraSpotlightHint' },
  prism: { label: 'ucAuroraPrism', hint: 'ucAuroraPrismHint' },
  horizon: { label: 'ucAuroraHorizon', hint: 'ucAuroraHorizonHint' },
  mesh: { label: 'ucAuroraMesh', hint: 'ucAuroraMeshHint' },
  halo: { label: 'ucAuroraHalo', hint: 'ucAuroraHaloHint' },
}

export const UIDIY_TEXTURE_KEYS: Record<CanvasTextureId, { label: MessageKey; hint: MessageKey }> = {
  clean: { label: 'ucTexClean', hint: 'ucTexCleanHint' },
  grain: { label: 'ucTexGrain', hint: 'ucTexGrainHint' },
  dots: { label: 'ucTexDots', hint: 'ucTexDotsHint' },
  grid: { label: 'ucTexGrid', hint: 'ucTexGridHint' },
  diagonal: { label: 'ucTexDiagonal', hint: 'ucTexDiagonalHint' },
  crosshatch: { label: 'ucTexCrosshatch', hint: 'ucTexCrosshatchHint' },
  blueprint: { label: 'ucTexBlueprint', hint: 'ucTexBlueprintHint' },
  waves: { label: 'ucTexWaves', hint: 'ucTexWavesHint' },
}

export const UIDIY_FONT_KEYS: Record<FontFamilyId, { label: MessageKey; hint: MessageKey }> = {
  editorial: { label: 'ucFontEditorial', hint: 'ucFontEditorialHint' },
  modern: { label: 'ucFontModern', hint: 'ucFontModernHint' },
  swiss: { label: 'ucFontSwiss', hint: 'ucFontSwissHint' },
  rounded: { label: 'ucFontRounded', hint: 'ucFontRoundedHint' },
  book: { label: 'ucFontBook', hint: 'ucFontBookHint' },
  terminal: { label: 'ucFontTerminal', hint: 'ucFontTerminalHint' },
  humanist: { label: 'ucFontHumanist', hint: 'ucFontHumanistHint' },
  display: { label: 'ucFontDisplay', hint: 'ucFontDisplayHint' },
}

export const UIDIY_BUTTON_KEYS: Record<ButtonStyleId, { label: MessageKey; hint: MessageKey }> = {
  solid: { label: 'ucBtnSolid', hint: 'ucBtnSolidHint' },
  gradient: { label: 'ucBtnGradient', hint: 'ucBtnGradientHint' },
  glass: { label: 'ucBtnGlass', hint: 'ucBtnGlassHint' },
  metallic: { label: 'ucBtnMetallic', hint: 'ucBtnMetallicHint' },
  velvet: { label: 'ucBtnVelvet', hint: 'ucBtnVelvetHint' },
  gloss: { label: 'ucBtnGloss', hint: 'ucBtnGlossHint' },
  press3d: { label: 'ucBtnPress3d', hint: 'ucBtnPress3dHint' },
  clay: { label: 'ucBtnClay', hint: 'ucBtnClayHint' },
  bevel: { label: 'ucBtnBevel', hint: 'ucBtnBevelHint' },
  neon: { label: 'ucBtnNeon', hint: 'ucBtnNeonHint' },
  duo: { label: 'ucBtnDuo', hint: 'ucBtnDuoHint' },
  hologram: { label: 'ucBtnHologram', hint: 'ucBtnHologramHint' },
  cyber: { label: 'ucBtnCyber', hint: 'ucBtnCyberHint' },
  'aurora-edge': { label: 'ucBtnAuroraEdge', hint: 'ucBtnAuroraEdgeHint' },
  soft: { label: 'ucBtnSoft', hint: 'ucBtnSoftHint' },
  outline: { label: 'ucBtnOutline', hint: 'ucBtnOutlineHint' },
  stamp: { label: 'ucBtnStamp', hint: 'ucBtnStampHint' },
  'ghost-tint': { label: 'ucBtnGhostTint', hint: 'ucBtnGhostTintHint' },
}

export const UIDIY_BUTTON_SHAPE_KEY: Record<ButtonShapeId, MessageKey> = {
  default: 'ucBtnShapeDefault',
  sharp: 'ucBtnShapeSharp',
  squircle: 'ucBtnShapeSquircle',
  pill: 'ucBtnShapePill',
}

export const UIDIY_BUTTON_CAT_KEY: Record<ButtonStyleCategory, MessageKey> = {
  all: 'uidiyBtnCatAll',
  light: 'uidiyBtnCatLight',
  tactile: 'uidiyBtnCatTactile',
  avant: 'uidiyBtnCatAvant',
  minimal: 'uidiyBtnCatMinimal',
}

export const UIDIY_BTN_COLOR_MODE_KEY: Record<ButtonColorMode, MessageKey> = {
  accent: 'uidiyBtnColorAccent',
  custom: 'uidiyBtnColorCustom',
}

export const UIDIY_CARD_KEYS: Record<CardStyleId, { label: MessageKey; hint: MessageKey }> = {
  elevated: { label: 'ucCardElevated', hint: 'ucCardElevatedHint' },
  glass: { label: 'ucCardGlass', hint: 'ucCardGlassHint' },
  outlined: { label: 'ucCardOutlined', hint: 'ucCardOutlinedHint' },
  tonal: { label: 'ucCardTonal', hint: 'ucCardTonalHint' },
  prism: { label: 'ucCardPrism', hint: 'ucCardPrismHint' },
  paper: { label: 'ucCardPaper', hint: 'ucCardPaperHint' },
  glow: { label: 'ucCardGlow', hint: 'ucCardGlowHint' },
  neubrutal: { label: 'ucCardNeubrutal', hint: 'ucCardNeubrutalHint' },
  velvet: { label: 'ucCardVelvet', hint: 'ucCardVelvetHint' },
  inset: { label: 'ucCardInset', hint: 'ucCardInsetHint' },
  'gradient-border': { label: 'ucCardGradientBorder', hint: 'ucCardGradientBorderHint' },
  'floating-depth': { label: 'ucCardFloatingDepth', hint: 'ucCardFloatingDepthHint' },
}

export const UIDIY_STRIP_KEY: Record<CardStripId, MessageKey> = {
  none: 'ucStripNone',
  glow: 'ucStripGlow',
  full: 'ucStripFull',
}

export const UIDIY_NAV_KEYS: Record<NavStyleId, { label: MessageKey; hint: MessageKey }> = {
  soft: { label: 'ucNavSoft', hint: 'ucNavSoftHint' },
  capsule: { label: 'ucNavCapsule', hint: 'ucNavCapsuleHint' },
  solid: { label: 'ucNavSolid', hint: 'ucNavSolidHint' },
  minimal: { label: 'ucNavMinimal', hint: 'ucNavMinimalHint' },
  bracket: { label: 'ucNavBracket', hint: 'ucNavBracketHint' },
  'pill-rail': { label: 'ucNavPillRail', hint: 'ucNavPillRailHint' },
  underline: { label: 'ucNavUnderline', hint: 'ucNavUnderlineHint' },
}

export const UIDIY_INPUT_KEYS: Record<InputStyleId, { label: MessageKey; hint: MessageKey }> = {
  outlined: { label: 'ucInputOutlined', hint: 'ucInputOutlinedHint' },
  filled: { label: 'ucInputFilled', hint: 'ucInputFilledHint' },
  underlined: { label: 'ucInputUnderlined', hint: 'ucInputUnderlinedHint' },
  glass: { label: 'ucInputGlass', hint: 'ucInputGlassHint' },
  pill: { label: 'ucInputPill', hint: 'ucInputPillHint' },
  'tinted-line': { label: 'ucInputTintedLine', hint: 'ucInputTintedLineHint' },
}

export const UIDIY_TAG_STYLE_KEY: Record<TagStyleId, MessageKey> = {
  soft: 'ucTagSoft',
  outline: 'ucTagOutline',
  solid: 'ucTagSolid',
  gradient: 'ucTagGradient',
  glass: 'ucTagGlass',
}

export const UIDIY_TAG_SHAPE_KEY: Record<TagShapeId, MessageKey> = {
  pill: 'ucTagShapePill',
  rounded: 'ucTagShapeRounded',
  square: 'ucTagShapeSquare',
}

export const UIDIY_CONTROL_KEY: Record<ControlStyleId, MessageKey> = {
  ios: 'ucCtrlIos',
  material: 'ucCtrlMaterial',
  minimal: 'ucCtrlMinimal',
  cyber: 'ucCtrlCyber',
}

export const UIDIY_TAB_STYLE_KEY: Record<TabStyleId, MessageKey> = {
  pill: 'ucTabPill',
  underline: 'ucTabUnderline',
  segmented: 'ucTabSegmented',
  lifted: 'ucTabLifted',
  minimal: 'ucTabMinimal',
}

export const UIDIY_TABLE_STYLE_KEY: Record<TableStyleId, MessageKey> = {
  clean: 'ucTableClean',
  striped: 'ucTableStriped',
  bordered: 'ucTableBordered',
  cards: 'ucTableCards',
}

export const UIDIY_RADIUS_KEY: Record<RadiusId, MessageKey> = {
  sharp: 'ucRadiusSharp',
  crisp: 'ucRadiusCrisp',
  balanced: 'ucRadiusBalanced',
  round: 'ucRadiusRound',
}

export const UIDIY_DENSITY_KEY: Record<DensityId, MessageKey> = {
  compact: 'ucDensityCompact',
  comfortable: 'ucDensityComfortable',
  spacious: 'ucDensitySpacious',
}

export const UIDIY_INK_KEY: Record<InkToneId, MessageKey> = {
  neutral: 'ucInkNeutral',
  cool: 'ucInkCool',
  warm: 'ucInkWarm',
  contrast: 'ucInkContrast',
}

export const UIDIY_ELEVATION_KEY: Record<ElevationId, MessageKey> = {
  flat: 'ucElevFlat',
  soft: 'ucElevSoft',
  floating: 'ucElevFloating',
  crisp: 'ucElevCrisp',
}

export const UIDIY_MOTION_KEY: Record<MotionId, MessageKey> = {
  none: 'ucMotionNone',
  snappy: 'ucMotionSnappy',
  smooth: 'ucMotionSmooth',
  spring: 'ucMotionSpring',
}

export const UIDIY_MOOD_KEY: Record<PresetMood, MessageKey> = {
  all: 'uidiyMoodAll',
  modern: 'uidiyMoodModern',
  editorial: 'uidiyMoodEditorial',
  playful: 'uidiyMoodPlayful',
  cyber: 'uidiyMoodCyber',
}

export const UIDIY_SHADE_KEY: Record<'100' | '300' | '500' | '700' | '900', MessageKey> = {
  '100': 'uidiyShade100',
  '300': 'uidiyShade300',
  '500': 'uidiyShade500',
  '700': 'uidiyShade700',
  '900': 'uidiyShade900',
}

export const UIDIY_COLLECTION_KEY: Record<string, MessageKey> = {
  signature: 'uidiyColSignature',
  heritage: 'uidiyColHeritage',
  morandi: 'uidiyColMorandi',
  dopamine: 'uidiyColDopamine',
  neon: 'uidiyColNeon',
}

export const UIDIY_ANGLE_HINT_KEY: Record<GradientAngle, MessageKey> = {
  '135deg': 'uidiyAngle135Hint',
  '90deg': 'uidiyAngle90Hint',
  '180deg': 'uidiyAngle180Hint',
  '45deg': 'uidiyAngle45Hint',
}

export const UIDIY_HARMONY_KEYS: Record<HarmonyMode, { label: MessageKey; hint: MessageKey }> = {
  analogous: { label: 'uidiyHarmonyAnalogous', hint: 'uidiyHarmonyAnalogousHint' },
  complementary: { label: 'uidiyHarmonyComplementary', hint: 'uidiyHarmonyComplementaryHint' },
  monochrome: { label: 'uidiyHarmonyMonochrome', hint: 'uidiyHarmonyMonochromeHint' },
  manual: { label: 'uidiyHarmonyManual', hint: 'uidiyHarmonyManualHint' },
}

export const UIDIY_INTENSITY_KEY: Record<CanvasIntensity, MessageKey> = {
  mist: 'uidiyIntensityMist',
  soft: 'uidiyIntensitySoft',
  vivid: 'uidiyIntensityVivid',
}

export const UIDIY_SWATCH_KEY: Record<string, MessageKey> = {
  terracotta: 'ucSwTerracotta',
  violet: 'ucSwViolet',
  amber: 'ucSwAmber',
  coral: 'ucSwCoral',
  jade: 'ucSwJade',
  sky: 'ucSwSky',
  obsidian: 'ucSwObsidian',
  rose: 'ucSwRose',
  ocean: 'ucSwOcean',
  celadon: 'ucSwCeladon',
  cinnabar: 'ucSwCinnabar',
  bamboo: 'ucSwBamboo',
  plum: 'ucSwPlum',
  ochre: 'ucSwOchre',
  indigoInk: 'ucSwIndigoInk',
  mistBlue: 'ucSwMistBlue',
  dustyRose: 'ucSwDustyRose',
  cardamom: 'ucSwCardamom',
  twilightLilac: 'ucSwTwilightLilac',
  warmClay: 'ucSwWarmClay',
  oatTaupe: 'ucSwOatTaupe',
  voltOrange: 'ucSwVoltOrange',
  berryPop: 'ucSwBerryPop',
  limeMint: 'ucSwLimeMint',
  cobaltRush: 'ucSwCobaltRush',
  hyperViolet: 'ucSwHyperViolet',
  flameRed: 'ucSwFlameRed',
  neonCyan: 'ucSwNeonCyan',
  laserMagenta: 'ucSwLaserMagenta',
  plasmaPurple: 'ucSwPlasmaPurple',
  auroraGreen: 'ucSwAuroraGreen',
  starAmber: 'ucSwStarAmber',
  midnightIndigo: 'ucSwMidnightIndigo',
}

export const UIDIY_PRESET_KEYS: Record<string, { label: MessageKey; desc: MessageKey }> = {
  'lgmon-paper': { label: 'ucPresetLgmonPaper', desc: 'ucPresetLgmonPaperDesc' },
  'liquid-aurora': { label: 'ucPresetLiquidAurora', desc: 'ucPresetLiquidAuroraDesc' },
  'ocean-glass': { label: 'ucPresetOceanGlass', desc: 'ucPresetOceanGlassDesc' },
  'swiss-precision': { label: 'ucPresetSwissPrecision', desc: 'ucPresetSwissPrecisionDesc' },
  'porcelain-ink': { label: 'ucPresetPorcelainInk', desc: 'ucPresetPorcelainInkDesc' },
  'forest-sanctuary': { label: 'ucPresetForestSanctuary', desc: 'ucPresetForestSanctuaryDesc' },
  'crimson-seal': { label: 'ucPresetCrimsonSeal', desc: 'ucPresetCrimsonSealDesc' },
  'cyber-neon': { label: 'ucPresetCyberNeon', desc: 'ucPresetCyberNeonDesc' },
  'mecha-ops': { label: 'ucPresetMechaOps', desc: 'ucPresetMechaOpsDesc' },
  'titanium-pro': { label: 'ucPresetTitaniumPro', desc: 'ucPresetTitaniumProDesc' },
  'sakura-clay': { label: 'ucPresetSakuraClay', desc: 'ucPresetSakuraClayDesc' },
  'pop-print': { label: 'ucPresetPopPrint', desc: 'ucPresetPopPrintDesc' },
  'keycap-desk': { label: 'ucPresetKeycapDesk', desc: 'ucPresetKeycapDeskDesc' },
  'hologram-prism': { label: 'ucPresetHologramPrism', desc: 'ucPresetHologramPrismDesc' },
  'mint-gloss': { label: 'ucPresetMintGloss', desc: 'ucPresetMintGlossDesc' },
  'amber-studio': { label: 'ucPresetAmberStudio', desc: 'ucPresetAmberStudioDesc' },
  'lavender-mist': { label: 'ucPresetLavenderMist', desc: 'ucPresetLavenderMistDesc' },
  'emerald-terminal': { label: 'ucPresetEmeraldTerminal', desc: 'ucPresetEmeraldTerminalDesc' },
  'midnight-velvet': { label: 'ucPresetMidnightVelvet', desc: 'ucPresetMidnightVelvetDesc' },
  'cobalt-command': { label: 'ucPresetCobaltCommand', desc: 'ucPresetCobaltCommandDesc' },
  'morandi-slate': { label: 'ucPresetMorandiSlate', desc: 'ucPresetMorandiSlateDesc' },
  'espresso-journal': { label: 'ucPresetEspressoJournal', desc: 'ucPresetEspressoJournalDesc' },
  'coral-sunset': { label: 'ucPresetCoralSunset', desc: 'ucPresetCoralSunsetDesc' },
  'glacier-frost': { label: 'ucPresetGlacierFrost', desc: 'ucPresetGlacierFrostDesc' },
  'obsidian-laser': { label: 'ucPresetObsidianLaser', desc: 'ucPresetObsidianLaserDesc' },
  'nordic-minimal': { label: 'ucPresetNordicMinimal', desc: 'ucPresetNordicMinimalDesc' },
  'tokyo-dusk': { label: 'ucPresetTokyoDusk', desc: 'ucPresetTokyoDuskDesc' },
  'nordic-fjord': { label: 'ucPresetNordicFjord', desc: 'ucPresetNordicFjordDesc' },
  'royal-cobalt': { label: 'ucPresetRoyalCobalt', desc: 'ucPresetRoyalCobaltDesc' },
  'jade-atelier': { label: 'ucPresetJadeAtelier', desc: 'ucPresetJadeAtelierDesc' },
  'velvet-noir': { label: 'ucPresetVelvetNoir', desc: 'ucPresetVelvetNoirDesc' },
  'sunlit-sand': { label: 'ucPresetSunlitSand', desc: 'ucPresetSunlitSandDesc' },
  'kyoto-matcha': { label: 'ucPresetKyotoMatcha', desc: 'ucPresetKyotoMatchaDesc' },
  'ivory-atelier': { label: 'ucPresetIvoryAtelier', desc: 'ucPresetIvoryAtelierDesc' },
  'azure-blueprint': { label: 'ucPresetAzureBlueprint', desc: 'ucPresetAzureBlueprintDesc' },
  'twilight-plum': { label: 'ucPresetTwilightPlum', desc: 'ucPresetTwilightPlumDesc' },
  'crimson-ops': { label: 'ucPresetCrimsonOps', desc: 'ucPresetCrimsonOpsDesc' },
  'lagoon-ribbon': { label: 'ucPresetLagoonRibbon', desc: 'ucPresetLagoonRibbonDesc' },
  'roast-espresso': { label: 'ucPresetRoastEspresso', desc: 'ucPresetRoastEspressoDesc' },
  'aurora-cyberdeck': { label: 'ucPresetAuroraCyberdeck', desc: 'ucPresetAuroraCyberdeckDesc' },
  'paper-hairline': { label: 'ucPresetPaperHairline', desc: 'ucPresetPaperHairlineDesc' },
  'berry-ribbon': { label: 'ucPresetBerryRibbon', desc: 'ucPresetBerryRibbonDesc' },
  'emerald-island': { label: 'ucPresetEmeraldIsland', desc: 'ucPresetEmeraldIslandDesc' },
  'cinnabar-editorial': { label: 'ucPresetCinnabarEditorial', desc: 'ucPresetCinnabarEditorialDesc' },
}

export const UIDIY_SUBPRESET_KEY: Record<string, MessageKey> = {
  'col-paper': 'ucSubColPaper',
  'col-aurora': 'ucSubColAurora',
  'col-ocean': 'ucSubColOcean',
  'col-forest': 'ucSubColForest',
  'col-sakura': 'ucSubColSakura',
  'col-amber': 'ucSubColAmber',
  'col-cyber': 'ucSubColCyber',
  'col-mint': 'ucSubColMint',
  'col-matcha': 'ucSubColMatcha',
  'col-twilight': 'ucSubColTwilight',
  'col-cobalt': 'ucSubColCobalt',
  'col-bronze': 'ucSubColBronze',
  'btn-clean': 'ucSubBtnClean',
  'btn-glass': 'ucSubBtnGlass',
  'btn-silk': 'ucSubBtnSilk',
  'btn-keycap': 'ucSubBtnKeycap',
  'btn-clay': 'ucSubBtnClay',
  'btn-neon': 'ucSubBtnNeon',
  'btn-pop': 'ucSubBtnPop',
  'btn-stamp': 'ucSubBtnStamp',
  'btn-bevel': 'ucSubBtnBevel',
  'btn-aurora': 'ucSubBtnAurora',
  'cmp-paper': 'ucSubCmpPaper',
  'cmp-glass': 'ucSubCmpGlass',
  'cmp-swiss': 'ucSubCmpSwiss',
  'cmp-prism': 'ucSubCmpPrism',
  'cmp-editorial': 'ucSubCmpEditorial',
  'cmp-tonal': 'ucSubCmpTonal',
  'cmp-cyber': 'ucSubCmpCyber',
  'cmp-cards': 'ucSubCmpCards',
  'cmp-dock-island': 'ucSubCmpDockIsland',
  'cmp-neon-frame': 'ucSubCmpNeonFrame',
}
