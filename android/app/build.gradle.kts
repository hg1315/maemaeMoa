import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 실제 주소는 Git 밖 local.properties 또는 -Pmoa.defaultServerUrl로만 주입한다.
val localBuildProperties = Properties().apply {
    rootProject.file("local.properties").takeIf { it.isFile }?.inputStream()?.use { load(it) }
}
val defaultServerUrl = providers.gradleProperty("moa.defaultServerUrl")
    .orElse(localBuildProperties.getProperty("moa.defaultServerUrl", "")).get().trim()
val defaultServerLiteral = "\"" + defaultServerUrl.replace("\\", "\\\\")
    .replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t") + "\""

android {
    namespace = "com.maemaemoa.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.maemaemoa.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 10
        versionName = "0.21.0"
        buildConfigField("String", "DEFAULT_SERVER_URL", defaultServerLiteral)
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
        // Robolectric(JVM에서 도는 안드로이드 흉내)이 합쳐진 매니페스트와 리소스를 읽게 한다.
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            // 메모리가 빠듯한 PC: 시험 JVM도 768MB, 한 번에 하나.
            it.maxHeapSize = "768m"
            it.maxParallelForks = 1
        }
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
    // 기기 없이 화면·WebView·MediaStore·알림·WorkManager를 확인한다(시험에만 쓴다. APK에는 들어가지 않는다).
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.work:work-testing:2.9.1")
}
