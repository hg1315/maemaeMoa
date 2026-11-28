"""업로드 이미지 판정과 썸네일. 한 파일을 한 번만 디코딩한다."""

from __future__ import annotations

import io
from dataclasses import dataclass
from datetime import date

from PIL import Image, ImageOps

from .config import MAX_PIXELS, THUMBNAIL_EDGE
from .capture_dates import exif_dates

# 이 세 디코더만 시도한다. 다른 형식은 열어 보지도 않는다.
_OPENERS = ("JPEG", "PNG", "WEBP")
# Pillow가 실제로 디코딩한 형식 → 보관 형식. MPO는 휴대폰 카메라가 만드는 다중 프레임 JPEG로,
# JPEG 디코더가 열고 나서 형식 이름만 MPO로 알려 준다.
_FORMATS = {"JPEG": "jpeg", "MPO": "jpeg", "PNG": "png", "WEBP": "webp"}
MEDIA_TYPES = {"jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}
EXTENSIONS = {"jpeg": "jpg", "png": "png", "webp": "webp"}

# 이 모드들은 그대로 축소해도 화질이 유지된다. 팔레트·1비트·16비트는 먼저 변환한다.
_DIRECT_MODES = {"L", "LA", "RGB", "RGBA", "CMYK"}
_DEEP_GRAY_MODES = {"I", "I;16", "I;16L", "I;16B", "I;16N"}
_ORIENTATION_TAG = 0x0112
_QUARTER_TURNS = {5, 6, 7, 8}


class UnsupportedImage(Exception):
    """JPEG·PNG·WebP가 아니거나 끝까지 디코딩되지 않는다."""


class TooManyPixels(Exception):
    """화소 수 상한을 넘는다."""


@dataclass(frozen=True)
class Inspected:
    format: str
    width: int
    height: int
    thumbnail: bytes
    capture_dates: tuple[date, ...] = ()


def inspect(data: bytes) -> Inspected:
    try:
        image = Image.open(io.BytesIO(data), formats=_OPENERS)
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise TooManyPixels from exc
    except (OSError, ValueError, SyntaxError) as exc:  # UnidentifiedImageError는 OSError다
        raise UnsupportedImage from exc

    with image:
        image_format = _FORMATS.get(image.format or "")
        width, height = image.size
        if image_format is None or width < 1 or height < 1:
            raise UnsupportedImage
        # 헤더만 읽은 상태다. 화소 수는 디코딩 전에 막는다.
        if width * height > MAX_PIXELS:
            raise TooManyPixels
        captured = exif_dates(image)
        try:
            small = _decode_small(image)
        except MemoryError:
            raise
        except Exception as exc:
            # 깨진 데이터에서 디코더가 내는 예외는 종류가 많다. 여기서만 넓게 잡는다.
            raise UnsupportedImage from exc
        small, turned = _upright(small)
        thumbnail = _encode(small)

    if turned:
        width, height = height, width
    return Inspected(image_format, width, height, thumbnail, captured)


def _has_alpha(image: Image.Image) -> bool:
    return image.mode in {"PA", "LA", "RGBA", "RGBa", "La"} or "transparency" in image.info


def _decode_small(image: Image.Image) -> Image.Image:
    """끝까지 디코딩하면서 썸네일 크기로 줄인다. 디코딩은 이 한 번뿐이다."""
    box = (THUMBNAIL_EDGE, THUMBNAIL_EDGE)
    resample = Image.Resampling.LANCZOS
    if image.mode in _DIRECT_MODES:
        # 디코딩 전에 호출해야 JPEG가 축소 디코딩(draft)되어 메모리를 적게 쓴다.
        image.thumbnail(box, resample)
        # 이미 작은 이미지는 thumbnail이 디코딩하지 않으므로, 깨진 파일을 여기서 걸러 낸다.
        image.load()
        return image
    image.load()
    if image.mode in _DEEP_GRAY_MODES:
        # 16비트 회색을 그대로 변환하면 255에서 잘려 하얗게 날아간다. 8비트 범위로 먼저 줄인다.
        small = image.point(lambda value: value / 256).convert("L")
    else:
        small = image.convert("RGBA" if _has_alpha(image) else "RGB")
    small.thumbnail(box, resample)
    return small


def _upright(image: Image.Image) -> tuple[Image.Image, bool]:
    """EXIF 방향을 적용한다. 가로세로가 바뀌는 회전이면 True."""
    try:
        orientation = image.getexif().get(_ORIENTATION_TAG)
        upright = ImageOps.exif_transpose(image)
    except Exception:
        # 이미지는 멀쩡한데 EXIF만 깨진 사진이 있다. 방향 정보가 없는 것으로 본다.
        return image, False
    return upright, orientation in _QUARTER_TURNS


def _encode(image: Image.Image) -> bytes:
    if image.mode not in {"RGB", "RGBA"}:
        image = image.convert("RGBA" if _has_alpha(image) else "RGB")
    output = io.BytesIO()
    image.save(output, "WEBP", quality=80, method=4, exif=b"")
    return output.getvalue()
