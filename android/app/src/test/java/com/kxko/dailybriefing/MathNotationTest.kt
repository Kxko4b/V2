package com.kxko.dailybriefing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MathNotationTest {

    @Test
    fun readsPowersAndRootsInGerman() {
        val spoken = MathNotation.speech("Was ist \$x^2 + sqrt(9)\$?", "de-DE")
        assertTrue(spoken, spoken.contains("x zum Quadrat"))
        assertTrue(spoken, spoken.contains("Wurzel aus 9"))
    }

    @Test
    fun readsFractionsInEnglish() {
        assertEquals("1 over 2", MathNotation.speech("\$frac(1, 2)\$", "en-GB"))
    }

    @Test
    fun usesDecimalCommaForGerman() {
        assertEquals("2,5 mal 2", MathNotation.speech("\$2.5 * 2\$", "de-DE"))
    }

    @Test
    fun leavesPlainTextAlone() {
        assertEquals("Hallo Welt", MathNotation.speech("Hallo Welt", "de-DE"))
    }

    @Test
    fun keepsAnEscapedDollarSign() {
        assertEquals("Es kostet \$5", MathNotation.speech("Es kostet \\\$5", "de-DE"))
    }
}
