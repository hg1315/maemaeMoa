import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.maemaemoa.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.maemaemoa.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.7.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = false
        // 이 PC는 외부망 조회 없이 돈다. 새 버전 확인 검사는 끈다.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    // 의존성은 셋뿐이다: 화면(ComponentActivity·권한 요청·뒤로 가기), 알림·여백 도우미, 백그라운드 자동 올리기.
    // 네트워크는 HttpURLConnection, JSON은 core/MiniJson. Compose·분석·광고·구글 플레이 서비스는 쓰지 않는다.
    implementation("androidx.activity:activity:1.9.3")
    implementation("androidx.core:core:1.15.0")
    implementation("androidx.work:work-runtime:2.9.1")
    testImplementation("junit:junit:4.13.2")
}
