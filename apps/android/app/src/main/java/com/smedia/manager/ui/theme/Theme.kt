package com.smedia.manager.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Emerald = Color(0xFF38A169)
val EmeraldBright = Color(0xFF4ADE80)
val EmeraldLight = Color(0xFF1F7A4D)
val Amber = Color(0xFFE89B2D)
val Plum = Color(0xFF9B4DCA)

val DarkCanvas = Color(0xFF0D1110)
val DarkSurface = Color(0xFF141A18)
val DarkRaised = Color(0xFF1B2320)
val DarkBorder = Color(0xFF26322D)
val DarkTextPrimary = Color(0xFFF1F5F3)
val DarkTextMuted = Color(0xFF8FA39B)

val LightCanvas = Color(0xFFF6F8F7)
val LightSurface = Color(0xFFFFFFFF)
val LightRaised = Color(0xFFEEF3F0)
val LightBorder = Color(0xFFD5E0DA)
val LightTextPrimary = Color(0xFF101915)
val LightTextMuted = Color(0xFF52665D)

private val SMediaDarkColors = darkColorScheme(
    primary = Emerald,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF153123),
    onPrimaryContainer = EmeraldBright,
    secondary = Amber,
    tertiary = Plum,
    background = DarkCanvas,
    onBackground = DarkTextPrimary,
    surface = DarkSurface,
    onSurface = DarkTextPrimary,
    surfaceVariant = DarkRaised,
    onSurfaceVariant = DarkTextMuted,
    outline = DarkBorder,
    error = Color(0xFFE05252),
)

private val SMediaLightColors = lightColorScheme(
    primary = EmeraldLight,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD9F0E3),
    onPrimaryContainer = EmeraldLight,
    secondary = Color(0xFFC97A12),
    tertiary = Color(0xFF7E3AF2),
    background = LightCanvas,
    onBackground = LightTextPrimary,
    surface = LightSurface,
    onSurface = LightTextPrimary,
    surfaceVariant = LightRaised,
    onSurfaceVariant = LightTextMuted,
    outline = LightBorder,
    error = Color(0xFFC53030),
)

@Composable
fun SMediaTheme(darkTheme: Boolean, content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (darkTheme) SMediaDarkColors else SMediaLightColors,
        content = content
    )
}
