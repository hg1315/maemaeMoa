// 플러그인과 라이브러리는 구글·Maven Central에서만 받는다(사용자 승인 범위).
pluginManagement {
    repositories {
        google()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "MaemaeMoa"
include(":app")
