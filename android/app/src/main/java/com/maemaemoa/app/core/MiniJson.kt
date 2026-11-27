package com.maemaemoa.app.core

/**
 * 서버 응답을 읽고 요청 본문을 쓰는 작은 JSON 도구.
 *
 * 안드로이드의 org.json은 JVM 단위 테스트에서 쓸 수 없어(빈 껍데기만 있다) 판단 로직과 네트워크 코드가
 * 기기 없이 돌 수 있도록 직접 둔다. 객체는 Map<String, Any?>, 배열은 List<Any?>, 수는 Long 또는 Double.
 */
object MiniJson {
    class ParseError(message: String) : Exception(message)

    fun parse(text: String): Any? {
        val reader = Reader(text)
        reader.skipSpace()
        val value = reader.value(0)
        reader.skipSpace()
        if (!reader.done()) throw ParseError("JSON 뒤에 남은 글자가 있습니다")
        return value
    }

    fun parseObject(text: String): Map<String, Any?> = parse(text).asObject() ?: throw ParseError("JSON 객체가 아닙니다")

    fun write(value: Any?): String = StringBuilder().also { append(it, value) }.toString()

    private fun append(out: StringBuilder, value: Any?) {
        when (value) {
            null -> out.append("null")
            is String -> quote(out, value)
            is Boolean -> out.append(value)
            is Int, is Long -> out.append(value)
            is Double -> out.append(if (value.isFinite()) value.toString() else "null")
            is Map<*, *> -> {
                out.append('{')
                var first = true
                for ((key, item) in value) {
                    if (!first) out.append(',')
                    first = false
                    quote(out, key.toString())
                    out.append(':')
                    append(out, item)
                }
                out.append('}')
            }
            is Iterable<*> -> {
                out.append('[')
                value.forEachIndexed { index, item ->
                    if (index > 0) out.append(',')
                    append(out, item)
                }
                out.append(']')
            }
            else -> quote(out, value.toString())
        }
    }

    private fun quote(out: StringBuilder, text: String) {
        out.append('"')
        for (ch in text) {
            when (ch) {
                '"' -> out.append("\\\"")
                '\\' -> out.append("\\\\")
                '\n' -> out.append("\\n")
                '\r' -> out.append("\\r")
                '\t' -> out.append("\\t")
                else -> if (ch < ' ') out.append(String.format("\\u%04x", ch.code)) else out.append(ch)
            }
        }
        out.append('"')
    }

    private class Reader(private val text: String) {
        private var pos = 0

        fun done() = pos >= text.length

        fun skipSpace() {
            while (pos < text.length && text[pos] in " \t\r\n") pos++
        }

        fun value(depth: Int): Any? {
            if (depth > 64) throw ParseError("JSON이 너무 깊습니다")
            if (done()) throw ParseError("JSON이 끝났습니다")
            return when (text[pos]) {
                '{' -> objectValue(depth)
                '[' -> arrayValue(depth)
                '"' -> stringValue()
                't' -> literal("true", true)
                'f' -> literal("false", false)
                'n' -> literal("null", null)
                else -> number()
            }
        }

        private fun literal(word: String, result: Any?): Any? {
            if (!text.startsWith(word, pos)) throw ParseError("알 수 없는 값")
            pos += word.length
            return result
        }

        private fun objectValue(depth: Int): Map<String, Any?> {
            val result = LinkedHashMap<String, Any?>()
            pos++
            skipSpace()
            if (peek() == '}') {
                pos++
                return result
            }
            while (true) {
                skipSpace()
                if (peek() != '"') throw ParseError("객체의 키가 문자열이 아닙니다")
                val key = stringValue()
                skipSpace()
                expect(':')
                skipSpace()
                result[key] = value(depth + 1)
                skipSpace()
                when (peek()) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return result
                    }
                    else -> throw ParseError("객체가 닫히지 않았습니다")
                }
            }
        }

        private fun arrayValue(depth: Int): List<Any?> {
            val result = ArrayList<Any?>()
            pos++
            skipSpace()
            if (peek() == ']') {
                pos++
                return result
            }
            while (true) {
                skipSpace()
                result.add(value(depth + 1))
                skipSpace()
                when (peek()) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return result
                    }
                    else -> throw ParseError("배열이 닫히지 않았습니다")
                }
            }
        }

        private fun stringValue(): String {
            expect('"')
            val out = StringBuilder()
            while (true) {
                if (done()) throw ParseError("문자열이 닫히지 않았습니다")
                val ch = text[pos++]
                when (ch) {
                    '"' -> return out.toString()
                    '\\' -> {
                        if (done()) throw ParseError("잘린 이스케이프")
                        when (val escaped = text[pos++]) {
                            '"', '\\', '/' -> out.append(escaped)
                            'b' -> out.append('\b')
                            'f' -> out.append('\u000c')
                            'n' -> out.append('\n')
                            'r' -> out.append('\r')
                            't' -> out.append('\t')
                            'u' -> {
                                if (pos + 4 > text.length) throw ParseError("잘린 \\u")
                                val code = text.substring(pos, pos + 4).toIntOrNull(16) ?: throw ParseError("틀린 \\u")
                                out.append(code.toChar())
                                pos += 4
                            }
                            else -> throw ParseError("알 수 없는 이스케이프")
                        }
                    }
                    else -> out.append(ch)
                }
            }
        }

        private fun number(): Number {
            val start = pos
            if (peek() == '-') pos++
            while (pos < text.length && (text[pos].isDigit() || text[pos] in ".eE+-")) pos++
            val raw = text.substring(start, pos)
            if (raw.isEmpty() || raw == "-") throw ParseError("알 수 없는 값")
            return if (raw.any { it in ".eE" }) {
                raw.toDoubleOrNull() ?: throw ParseError("틀린 수")
            } else {
                raw.toLongOrNull() ?: raw.toDoubleOrNull() ?: throw ParseError("틀린 수")
            }
        }

        private fun peek(): Char = if (done()) '\u0000' else text[pos]

        private fun expect(ch: Char) {
            if (peek() != ch) throw ParseError("'$ch'가 와야 합니다")
            pos++
        }
    }
}

/** JSON 값이 객체면 그대로(키는 [MiniJson]이 언제나 문자열로 만든다), 아니면 null. */
@Suppress("UNCHECKED_CAST")
fun Any?.asObject(): Map<String, Any?>? = this as? Map<String, Any?>

/** JSON 객체에서 값을 꺼내는 작은 도우미. */
fun Map<String, Any?>.string(key: String): String? = this[key] as? String
fun Map<String, Any?>.long(key: String): Long? = (this[key] as? Number)?.toLong()
fun Map<String, Any?>.obj(key: String): Map<String, Any?>? = this[key].asObject()
fun Map<String, Any?>.list(key: String): List<Any?> = (this[key] as? List<*>)?.toList() ?: emptyList()
