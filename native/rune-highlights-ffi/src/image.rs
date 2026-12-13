//! Native pixel work for attachment preparation (`tui/src/state/imageCompression.ts` decides the policy).
//!
//! The ABI is handle based so the policy decodes a source once: `t3_img_decode` returns an opaque image,
//! `t3_img_resize` derives a smaller one, `t3_img_encode_*` writes bytes, `t3_img_free` releases an image.
//! `t3_img_info` reads a header without decoding pixels. Every entry point returns null/0 on failure.

use ::image::codecs::jpeg::JpegEncoder;
use ::image::codecs::png::PngEncoder;
use ::image::imageops::FilterType;
use ::image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageReader, RgbImage, RgbaImage,
};
use std::io::Cursor;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::slice;

/// Resizing filter. Measured on a noisy 4000x3000 source scaled to 2000x1500: Triangle 128-150 ms, CatmullRom
/// 205-258 ms, Lanczos3 234-387 ms. Triangle keeps every resize well under the 250 ms main-thread budget.
const RESIZE_FILTER: FilterType = FilterType::Triangle;

/// A decoded image, normalized to 8-bit RGB (opaque sources) or RGBA.
pub struct Image(DynamicImage);

fn normalize(image: DynamicImage) -> DynamicImage {
    if image.color().has_alpha() {
        DynamicImage::ImageRgba8(image.into_rgba8())
    } else {
        DynamicImage::ImageRgb8(image.into_rgb8())
    }
}

fn into_handle(image: DynamicImage) -> *mut Image {
    Box::into_raw(Box::new(Image(image)))
}

fn into_bytes(bytes: Vec<u8>, out_len: *mut usize) -> *mut u8 {
    let boxed = bytes.into_boxed_slice();
    unsafe { *out_len = boxed.len() };
    Box::into_raw(boxed) as *mut u8
}

/// JPEG has no alpha: flatten onto the white matte web paints before drawing.
fn flatten_on_white(image: &RgbaImage) -> RgbImage {
    let mut flat = RgbImage::new(image.width(), image.height());
    for (source, target) in image.pixels().zip(flat.pixels_mut()) {
        let alpha = u32::from(source[3]);
        for channel in 0..3 {
            let value = u32::from(source[channel]);
            target[channel] = ((value * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
        }
    }
    flat
}

fn decode(bytes: &[u8]) -> Option<DynamicImage> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok()?;
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    Some(normalize(image))
}

fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()
}

fn encode_png(image: &DynamicImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let color = if image.color().has_alpha() {
        ExtendedColorType::Rgba8
    } else {
        ExtendedColorType::Rgb8
    };
    PngEncoder::new(&mut out)
        .write_image(image.as_bytes(), image.width(), image.height(), color)
        .ok()?;
    Some(out)
}

fn encode_jpeg(image: &DynamicImage, quality: u8) -> Option<Vec<u8>> {
    let flat;
    let rgb: &RgbImage = match image {
        DynamicImage::ImageRgb8(rgb) => rgb,
        DynamicImage::ImageRgba8(rgba) => {
            flat = flatten_on_white(rgba);
            &flat
        }
        _ => return None,
    };
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, quality)
        .write_image(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .ok()?;
    Some(out)
}

/// Writes `[width, height]` (two native-endian u32) for the image in `data`, without decoding pixels.
/// Returns 1 on success and 0 when the format is unknown or the header is unreadable.
///
/// # Safety
/// `data_ptr` must point to `data_len` readable bytes and `out_dims` to two writable `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_info(data_ptr: *const u8, data_len: usize, out_dims: *mut u32) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        if data_ptr.is_null() || out_dims.is_null() {
            return 0;
        }
        let bytes = unsafe { slice::from_raw_parts(data_ptr, data_len) };
        let Some((width, height)) = dimensions(bytes) else {
            return 0;
        };
        unsafe {
            *out_dims = width;
            *out_dims.add(1) = height;
        }
        1
    }))
    .unwrap_or(0)
}

/// Decodes PNG, JPEG, GIF (first frame) or WebP, applying the EXIF orientation. Returns null on failure.
///
/// # Safety
/// `data_ptr` must point to `data_len` readable bytes. Release the result with `t3_img_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_decode(data_ptr: *const u8, data_len: usize) -> *mut Image {
    catch_unwind(AssertUnwindSafe(|| {
        if data_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let bytes = unsafe { slice::from_raw_parts(data_ptr, data_len) };
        decode(bytes).map_or(std::ptr::null_mut(), into_handle)
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Builds an image from `width * height * 4` RGBA bytes. Returns null on a size mismatch.
///
/// # Safety
/// `data_ptr` must point to `data_len` readable bytes. Release the result with `t3_img_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_from_rgba(
    data_ptr: *const u8,
    data_len: usize,
    width: i32,
    height: i32,
) -> *mut Image {
    catch_unwind(AssertUnwindSafe(|| {
        if data_ptr.is_null() || width <= 0 || height <= 0 {
            return std::ptr::null_mut();
        }
        let bytes = unsafe { slice::from_raw_parts(data_ptr, data_len) }.to_vec();
        RgbaImage::from_raw(width as u32, height as u32, bytes)
            .map_or(std::ptr::null_mut(), |rgba| {
                into_handle(DynamicImage::ImageRgba8(rgba))
            })
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Writes `[width, height]` (two native-endian u32) of a decoded image. Returns 1 on success.
///
/// # Safety
/// `image` must come from this module and `out_dims` must point to two writable `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_dimensions(image: *const Image, out_dims: *mut u32) -> i32 {
    if image.is_null() || out_dims.is_null() {
        return 0;
    }
    let image = unsafe { &(*image).0 };
    unsafe {
        *out_dims = image.width();
        *out_dims.add(1) = image.height();
    }
    1
}

/// Returns a copy of `image` resized to exactly `width` x `height`, or null on failure.
///
/// # Safety
/// `image` must come from this module. Release the result with `t3_img_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_resize(image: *const Image, width: i32, height: i32) -> *mut Image {
    catch_unwind(AssertUnwindSafe(|| {
        if image.is_null() || width <= 0 || height <= 0 {
            return std::ptr::null_mut();
        }
        let image = unsafe { &(*image).0 };
        into_handle(image.resize_exact(width as u32, height as u32, RESIZE_FILTER))
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Encodes `image` as PNG. Returns a buffer of `*out_len` bytes (free with `t3_img_free_bytes`) or null.
///
/// # Safety
/// `image` must come from this module and `out_len` must point to a writable `usize`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_encode_png(image: *const Image, out_len: *mut usize) -> *mut u8 {
    catch_unwind(AssertUnwindSafe(|| {
        if image.is_null() || out_len.is_null() {
            return std::ptr::null_mut();
        }
        let image = unsafe { &(*image).0 };
        encode_png(image).map_or(std::ptr::null_mut(), |bytes| into_bytes(bytes, out_len))
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Encodes `image` as JPEG at `quality` (1-100) on a white matte. Returns a buffer of `*out_len` bytes
/// (free with `t3_img_free_bytes`) or null.
///
/// # Safety
/// `image` must come from this module and `out_len` must point to a writable `usize`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_encode_jpeg(
    image: *const Image,
    quality: i32,
    out_len: *mut usize,
) -> *mut u8 {
    catch_unwind(AssertUnwindSafe(|| {
        if image.is_null() || out_len.is_null() || !(1..=100).contains(&quality) {
            return std::ptr::null_mut();
        }
        let image = unsafe { &(*image).0 };
        encode_jpeg(image, quality as u8)
            .map_or(std::ptr::null_mut(), |bytes| into_bytes(bytes, out_len))
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Releases an image from `t3_img_decode`, `t3_img_from_rgba` or `t3_img_resize`.
///
/// # Safety
/// `image` must be null or a live handle that is not used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_free(image: *mut Image) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !image.is_null() {
            drop(unsafe { Box::from_raw(image) });
        }
    }));
}

/// Releases a buffer from `t3_img_encode_png` or `t3_img_encode_jpeg`.
///
/// # Safety
/// `data` and `len` must be a buffer and length returned by an encode call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_img_free_bytes(data: *mut u8, len: usize) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !data.is_null() && len > 0 {
            drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(data, len)) });
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient(width: u32, height: u32, alpha: u8) -> DynamicImage {
        let mut rgba = RgbaImage::new(width, height);
        for (x, y, pixel) in rgba.enumerate_pixels_mut() {
            pixel.0 = [(x % 256) as u8, (y % 256) as u8, ((x + y) % 256) as u8, alpha];
        }
        DynamicImage::ImageRgba8(rgba)
    }

    fn info(bytes: &[u8]) -> Option<(u32, u32)> {
        let mut dims = [0u32; 2];
        (unsafe { t3_img_info(bytes.as_ptr(), bytes.len(), dims.as_mut_ptr()) } == 1)
            .then_some((dims[0], dims[1]))
    }

    fn take(data: *mut u8, len: usize) -> Vec<u8> {
        assert!(!data.is_null());
        let bytes = unsafe { slice::from_raw_parts(data, len) }.to_vec();
        unsafe { t3_img_free_bytes(data, len) };
        bytes
    }

    #[test]
    fn png_round_trips_through_decode_resize_and_encode() {
        let source = encode_png(&gradient(300, 150, 255)).unwrap();
        assert_eq!(info(&source), Some((300, 150)));

        let image = unsafe { t3_img_decode(source.as_ptr(), source.len()) };
        assert!(!image.is_null());
        let small = unsafe { t3_img_resize(image, 200, 100) };
        assert!(!small.is_null());
        let mut dims = [0u32; 2];
        assert_eq!(unsafe { t3_img_dimensions(small, dims.as_mut_ptr()) }, 1);
        assert_eq!(dims, [200, 100]);

        let mut len = 0usize;
        let png = take(unsafe { t3_img_encode_png(small, &mut len) }, len);
        assert_eq!(info(&png), Some((200, 100)));
        assert_eq!(&png[..4], &[0x89, b'P', b'N', b'G']);
        unsafe {
            t3_img_free(small);
            t3_img_free(image);
        }
    }

    #[test]
    fn jpeg_quality_changes_size_and_flattens_alpha_on_white() {
        let image = unsafe {
            let rgba = gradient(64, 64, 0);
            t3_img_from_rgba(rgba.as_bytes().as_ptr(), rgba.as_bytes().len(), 64, 64)
        };
        assert!(!image.is_null());
        let (mut low_len, mut high_len) = (0usize, 0usize);
        let low = take(unsafe { t3_img_encode_jpeg(image, 20, &mut low_len) }, low_len);
        let high = take(unsafe { t3_img_encode_jpeg(image, 95, &mut high_len) }, high_len);
        assert!(low.len() <= high.len());
        let decoded = decode(&high).unwrap();
        // Fully transparent pixels become the white matte.
        let pixel = decoded.to_rgb8().get_pixel(10, 10).0;
        assert!(pixel.iter().all(|channel| *channel >= 250), "{pixel:?}");
        unsafe { t3_img_free(image) };
    }

    #[test]
    fn invalid_input_fails_without_panicking() {
        let junk = [1u8, 2, 3, 4, 5, 6, 7, 8];
        assert_eq!(info(&junk), None);
        assert!(unsafe { t3_img_decode(junk.as_ptr(), junk.len()) }.is_null());
        assert!(unsafe { t3_img_decode(std::ptr::null(), 0) }.is_null());
        assert!(unsafe { t3_img_resize(std::ptr::null(), 10, 10) }.is_null());
        let rgba = [0u8; 4];
        assert!(unsafe { t3_img_from_rgba(rgba.as_ptr(), rgba.len(), 2, 2) }.is_null());
        let image = unsafe { t3_img_from_rgba(rgba.as_ptr(), rgba.len(), 1, 1) };
        assert!(!image.is_null());
        assert!(unsafe { t3_img_resize(image, 0, 5) }.is_null());
        let mut len = 0usize;
        assert!(unsafe { t3_img_encode_jpeg(image, 0, &mut len) }.is_null());
        unsafe { t3_img_free(image) };
    }

    #[test]
    fn truncated_png_is_unreadable() {
        let source = encode_png(&gradient(64, 64, 255)).unwrap();
        let truncated = &source[..source.len() / 2];
        assert!(unsafe { t3_img_decode(truncated.as_ptr(), truncated.len()) }.is_null());
    }
}
