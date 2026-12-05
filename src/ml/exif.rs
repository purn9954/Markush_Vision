use image::DynamicImage;
use std::path::Path;

use crate::error::{AppError, AppResult};

/// Opens an image from disk and applies EXIF orientation (if JPEG) so rotated phone photos
/// are upright before face detection.
pub fn open_oriented_image(path: &Path) -> AppResult<DynamicImage> {
    let bytes = std::fs::read(path)
        .map_err(|e| AppError::Ml(format!("Failed to read image {:?}: {e}", path)))?;
    load_oriented_image(&bytes)
}

/// Decodes an image from memory and applies JPEG EXIF orientation tag (0x0112).
pub fn load_oriented_image(bytes: &[u8]) -> AppResult<DynamicImage> {
    let img = image::load_from_memory(bytes)
        .map_err(|e| AppError::Ml(format!("Failed to decode image: {e}")))?;

    let orientation = read_jpeg_exif_orientation(bytes).unwrap_or(1);
    Ok(apply_exif_orientation(img, orientation))
}

pub fn apply_exif_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Minimal, zero-dependency parser for JPEG EXIF Orientation tag (0x0112).
pub fn read_jpeg_exif_orientation(data: &[u8]) -> Option<u16> {
    if data.len() < 12 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }

    let mut pos = 2usize;
    while pos + 4 <= data.len() {
        if data[pos] != 0xFF {
            return None;
        }
        let marker = data[pos + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        let seg_len = u16::from_be_bytes([data[pos + 2], data[pos + 3]]) as usize;
        if seg_len < 2 || pos + 2 + seg_len > data.len() {
            return None;
        }

        // APP1 marker with "Exif\0\0"
        if marker == 0xE1 && seg_len >= 16 && &data[pos + 4..pos + 10] == b"Exif\0\0" {
            let tiff = &data[pos + 10..pos + 2 + seg_len];
            return parse_tiff_orientation(tiff);
        }

        pos += 2 + seg_len;
    }

    None
}

fn parse_tiff_orientation(tiff: &[u8]) -> Option<u16> {
    if tiff.len() < 8 {
        return None;
    }
    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };

    let read_u16 = |off: usize| -> Option<u16> {
        let b = tiff.get(off..off + 2)?;
        Some(if little_endian {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        })
    };

    let read_u32 = |off: usize| -> Option<u32> {
        let b = tiff.get(off..off + 4)?;
        Some(if little_endian {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        })
    };

    if read_u16(2)? != 42 {
        return None;
    }

    let ifd_offset = read_u32(4)? as usize;
    let entry_count = read_u16(ifd_offset)? as usize;

    for i in 0..entry_count {
        let entry_off = ifd_offset + 2 + i * 12;
        let tag = read_u16(entry_off)?;
        if tag == 0x0112 {
            return read_u16(entry_off + 8);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_read_exif_orientation_returns_none_on_non_jpeg() {
        assert_eq!(read_jpeg_exif_orientation(b"not a jpeg"), None);
    }
}

