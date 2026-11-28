package com.maemaemoa.app.core

/** 올리기 한 번의 결과를 어떻게 다룰지. */
enum class Outcome {
    /** 올렸다(새 사진이든 이미 있던 사진이든). */
    DONE,
    /** 나중에 다시 시도한다(네트워크 오류, 서버 5xx, 429 등). 버리지 않고 상한 간격으로 계속 시도한다. */
    RETRY,
    /** 연결이 끊겼다(토큰 폐기·해제). 모든 올리기를 멈추고 사용자에게 알린다. */
    STOP,
    /** 이 파일은 다시 보내도 안 된다(413 크기, 415 형식, 422 검증). 대기열에서 뺀다. */
    DROP,
}

/** 재시도 간격과 응답 분류. 안드로이드 API와 떨어진 순수 코드. */
object RetryPolicy {
    const val FIRST_DELAY_MILLIS = 30_000L
    const val MAX_DELAY_MILLIS = 6 * 60 * 60 * 1000L

    /** 이만큼 실패하면(약 14.5시간) 사용자에게 한 번 알린다. 그 뒤에도 6시간마다 계속 시도한다. */
    const val WARN_AFTER_ATTEMPTS = 12

    /** attempts번 실패한 뒤 다음 시도까지 기다릴 시간: 30초에서 시작해 두 배씩, 최대 6시간. */
    fun delayMillis(attempts: Int): Long {
        if (attempts <= 0) return 0
        var delay = FIRST_DELAY_MILLIS
        repeat(attempts - 1) {
            delay *= 2
            if (delay >= MAX_DELAY_MILLIS) return MAX_DELAY_MILLIS
        }
        return delay
    }

    /** HTTP 상태(네트워크 오류면 null)를 처리 방법으로 바꾼다. */
    fun classify(status: Int?): Outcome = when {
        status == null -> Outcome.RETRY
        status in 200..299 -> Outcome.DONE
        status == 401 -> Outcome.STOP
        status == 413 || status == 415 || status == 422 -> Outcome.DROP
        status == 429 || status >= 500 -> Outcome.RETRY
        // 403(다른 출처로 막힘)·404 등은 설정 문제다. 같은 요청을 되풀이해도 바뀌지 않으므로 늦게 다시 본다.
        else -> Outcome.RETRY
    }

    fun shouldWarn(attempts: Int): Boolean = attempts >= WARN_AFTER_ATTEMPTS
}
