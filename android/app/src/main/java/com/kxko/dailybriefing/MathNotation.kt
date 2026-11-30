package com.kxko.dailybriefing

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.unit.em

/**
 * Maths in quiz questions. Text between dollar signs is maths, for example $x^2 + sqrt(x+1)$.
 * Inside the dollar signs: ^ for powers, _ for subscripts, sqrt(expr), root(n, expr), frac(top, bottom),
 * * for multiplication and the symbols <=, >=, !=, +-, -> and pi. A backslash before a dollar sign writes a plain dollar sign.
 *
 * [display] draws the notation on screen (real superscripts and subscripts), [speech] turns it into words for the voice.
 * The web app reads the same notation (math.js).
 */
object MathNotation {

    private data class Part(val text: String, val math: Boolean)
    private data class Run(val text: String, val shift: Int)

    private val FUNC = Regex("^(sqrt|root|frac)\\(")
    private val SCRIPT_TOKEN = Regex("^-?(?:\\d+(?:\\.\\d+)?|[A-Za-z])")

    /** Splits text into plain and maths parts. A backslash before a dollar sign keeps it as a literal dollar sign. */
    private fun split(input: String): List<Part> {
        val parts = mutableListOf<Part>()
        val buffer = StringBuilder()
        var i = 0
        while (i < input.length) {
            val c = input[i]
            if (c == '\\' && i + 1 < input.length && input[i + 1] == '$') {
                buffer.append('$')
                i += 2
                continue
            }
            if (c == '$') {
                val end = input.indexOf('$', i + 1)
                if (end > i + 1) {
                    if (buffer.isNotEmpty()) {
                        parts.add(Part(buffer.toString(), false))
                        buffer.setLength(0)
                    }
                    parts.add(Part(input.substring(i + 1, end), true))
                    i = end + 1
                    continue
                }
            }
            buffer.append(c)
            i++
        }
        if (buffer.isNotEmpty()) parts.add(Part(buffer.toString(), false))
        return parts
    }

    /** Index of the ")" that closes the "(" at [open], or -1 when it never closes. */
    private fun matchParen(s: String, open: Int): Int {
        var depth = 0
        for (i in open until s.length) {
            if (s[i] == '(') {
                depth++
            } else if (s[i] == ')') {
                depth--
                if (depth == 0) return i
            }
        }
        return -1
    }

    /** Splits "a, b" at commas that are not inside brackets. */
    private fun splitTop(s: String): List<String> {
        val parts = mutableListOf<String>()
        var depth = 0
        var start = 0
        for (i in s.indices) {
            val c = s[i]
            if (c == '(') {
                depth++
            } else if (c == ')') {
                depth--
            } else if (c == ',' && depth == 0) {
                parts.add(s.substring(start, i).trim())
                start = i + 1
            }
        }
        parts.add(s.substring(start).trim())
        return parts
    }

    // ---------- on screen ----------

    /** One maths expression as runs of text; shift is 0 for normal text, 1 for a superscript and -1 for a subscript. */
    private fun runs(s: String, shift: Int): List<Run> {
        val out = mutableListOf<Run>()
        val plain = StringBuilder()
        fun flush() {
            if (plain.isNotEmpty()) {
                out.add(Run(plain.toString(), shift))
                plain.setLength(0)
            }
        }
        var i = 0
        while (i < s.length) {
            val fn = FUNC.find(s.substring(i))
            if (fn != null && (i == 0 || !s[i - 1].isLetter())) {
                val open = i + fn.value.length - 1
                val close = matchParen(s, open)
                if (close != -1) {
                    val name = fn.groupValues[1]
                    val inner = s.substring(open + 1, close)
                    val args = splitTop(inner)
                    var done = true
                    if (name == "sqrt") {
                        flush()
                        out.add(Run("√(", shift))
                        out.addAll(runs(inner, shift))
                        out.add(Run(")", shift))
                    } else if (name == "frac" && args.size == 2) {
                        flush()
                        out.add(Run("(", shift))
                        out.addAll(runs(args[0], shift))
                        out.add(Run(")/(", shift))
                        out.addAll(runs(args[1], shift))
                        out.add(Run(")", shift))
                    } else if (name == "root" && args.size == 2) {
                        flush()
                        out.addAll(runs(args[0], 1))
                        out.add(Run("√(", shift))
                        out.addAll(runs(args[1], shift))
                        out.add(Run(")", shift))
                    } else {
                        done = false
                    }
                    if (done) {
                        i = close + 1
                        continue
                    }
                }
            }

            val c = s[i]
            if (c == '^' || c == '_') {
                val sh = if (c == '^') 1 else -1
                var arg: String? = null
                var next = i + 1
                if (next < s.length && s[next] == '(') {
                    val close = matchParen(s, next)
                    if (close != -1) {
                        arg = s.substring(next + 1, close)
                        next = close + 1
                    }
                } else {
                    val tok = SCRIPT_TOKEN.find(s.substring(next))
                    if (tok != null) {
                        arg = tok.value
                        next += tok.value.length
                    }
                }
                if (arg != null) {
                    flush()
                    out.addAll(runs(arg, sh))
                    i = next
                    continue
                }
            }

            if (s.startsWith("<=", i)) { plain.append('≤'); i += 2; continue }
            if (s.startsWith(">=", i)) { plain.append('≥'); i += 2; continue }
            if (s.startsWith("!=", i)) { plain.append('≠'); i += 2; continue }
            if (s.startsWith("+-", i)) { plain.append('±'); i += 2; continue }
            if (s.startsWith("->", i)) { plain.append('→'); i += 2; continue }
            if (c == '*') { plain.append('·'); i++; continue }
            if (c == '-') { plain.append('−'); i++; continue }
            if (s.startsWith("pi", i, ignoreCase = true) &&
                !(i > 0 && s[i - 1].isLetter()) &&
                !(i + 2 < s.length && s[i + 2].isLetter())
            ) {
                plain.append('π')
                i += 2
                continue
            }
            plain.append(c)
            i++
        }
        flush()
        return out
    }

    /** The text with its maths drawn as superscripts, subscripts and symbols. */
    fun display(text: String): AnnotatedString = buildAnnotatedString {
        for (part in split(text)) {
            if (!part.math) {
                append(part.text)
            } else {
                for (run in runs(part.text, 0)) {
                    if (run.shift == 0) {
                        append(run.text)
                    } else {
                        val style = SpanStyle(
                            baselineShift = if (run.shift > 0) BaselineShift.Superscript else BaselineShift.Subscript,
                            fontSize = 0.75.em
                        )
                        pushStyle(style)
                        append(run.text)
                        pop()
                    }
                }
            }
        }
    }

    // ---------- spoken ----------

    private class Words(
        val squared: String,
        val cubed: String,
        val power: String,
        val sub: String,
        val sqrt: String,
        val nthRoot: String,
        val over: String,
        val times: String,
        val minus: String,
        val plus: String,
        val equals: String,
        val le: String,
        val ge: String,
        val ne: String,
        val pm: String,
        val arrow: String,
        val pi: String
    )

    private val GERMAN = Words(
        squared = "zum Quadrat", cubed = "hoch drei", power = "hoch", sub = "index",
        sqrt = "Wurzel aus", nthRoot = "-te Wurzel aus", over = "durch", times = "mal",
        minus = "minus", plus = "plus", equals = "gleich", le = "kleiner gleich", ge = "größer gleich",
        ne = "ungleich", pm = "plus minus", arrow = "ergibt", pi = "Pi"
    )
    private val ENGLISH = Words(
        squared = "squared", cubed = "cubed", power = "to the power of", sub = "sub",
        sqrt = "square root of", nthRoot = "th root of", over = "over", times = "times",
        minus = "minus", plus = "plus", equals = "equals", le = "less than or equal to",
        ge = "greater than or equal to", ne = "not equal to", pm = "plus or minus", arrow = "gives", pi = "pi"
    )
    private val DUTCH = Words(
        squared = "kwadraat", cubed = "tot de derde macht", power = "tot de macht", sub = "index",
        sqrt = "wortel uit", nthRoot = "e machtswortel uit", over = "gedeeld door", times = "keer",
        minus = "min", plus = "plus", equals = "is gelijk aan", le = "is kleiner dan of gelijk aan",
        ge = "is groter dan of gelijk aan", ne = "is niet gelijk aan", pm = "plus of min", arrow = "geeft", pi = "pi"
    )

    private fun words(lang: String): Words =
        if (lang.startsWith("en")) ENGLISH else if (lang.startsWith("nl")) DUTCH else GERMAN

    private fun say(s: String, w: Words): String {
        val sb = StringBuilder()
        fun add(t: String) {
            if (t.isNotBlank()) sb.append(' ').append(t.trim()).append(' ')
        }
        var i = 0
        while (i < s.length) {
            val fn = FUNC.find(s.substring(i))
            if (fn != null && (i == 0 || !s[i - 1].isLetter())) {
                val open = i + fn.value.length - 1
                val close = matchParen(s, open)
                if (close != -1) {
                    val name = fn.groupValues[1]
                    val inner = s.substring(open + 1, close)
                    val args = splitTop(inner)
                    var done = true
                    if (name == "sqrt") {
                        add(w.sqrt)
                        add(say(inner, w))
                    } else if (name == "frac" && args.size == 2) {
                        add(say(args[0], w))
                        add(w.over)
                        add(say(args[1], w))
                    } else if (name == "root" && args.size == 2) {
                        add(say(args[0], w).trim() + w.nthRoot)
                        add(say(args[1], w))
                    } else {
                        done = false
                    }
                    if (done) {
                        i = close + 1
                        continue
                    }
                }
            }

            val c = s[i]
            if (c == '^' || c == '_') {
                var arg: String? = null
                var next = i + 1
                if (next < s.length && s[next] == '(') {
                    val close = matchParen(s, next)
                    if (close != -1) {
                        arg = s.substring(next + 1, close)
                        next = close + 1
                    }
                } else {
                    val tok = SCRIPT_TOKEN.find(s.substring(next))
                    if (tok != null) {
                        arg = tok.value
                        next += tok.value.length
                    }
                }
                if (arg != null) {
                    if (c == '^') {
                        if (arg == "2") {
                            add(w.squared)
                        } else if (arg == "3") {
                            add(w.cubed)
                        } else {
                            add(w.power)
                            add(say(arg, w))
                        }
                    } else {
                        add(w.sub)
                        add(say(arg, w))
                    }
                    i = next
                    continue
                }
            }

            if (s.startsWith("<=", i)) { add(w.le); i += 2; continue }
            if (s.startsWith(">=", i)) { add(w.ge); i += 2; continue }
            if (s.startsWith("!=", i)) { add(w.ne); i += 2; continue }
            if (s.startsWith("+-", i)) { add(w.pm); i += 2; continue }
            if (s.startsWith("->", i)) { add(w.arrow); i += 2; continue }
            if (s.startsWith("pi", i, ignoreCase = true) &&
                !(i > 0 && s[i - 1].isLetter()) &&
                !(i + 2 < s.length && s[i + 2].isLetter())
            ) {
                add(w.pi)
                i += 2
                continue
            }
            if (c == '*') {
                add(w.times)
            } else if (c == '-') {
                add(w.minus)
            } else if (c == '+') {
                add(w.plus)
            } else if (c == '=') {
                add(w.equals)
            } else if (c == '/') {
                add(w.over)
            } else if (c == '(' || c == ')') {
                sb.append(' ')
            } else {
                sb.append(c)
            }
            i++
        }
        return sb.toString()
    }

    /** The text with its maths written out in words, for the voice. [lang] is a tag like de-DE, en-GB or nl-NL. */
    fun speech(text: String, lang: String): String {
        val w = words(lang)
        val decimalComma = !lang.startsWith("en")
        val sb = StringBuilder()
        for (part in split(text)) {
            if (!part.math) {
                sb.append(part.text)
            } else {
                var spoken = say(part.text, w)
                if (decimalComma) spoken = spoken.replace(Regex("(\\d)\\.(\\d)"), "\$1,\$2")
                sb.append(' ').append(spoken).append(' ')
            }
        }
        return sb.toString().replace(Regex("\\s+"), " ").trim()
    }
}
