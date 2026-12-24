use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage};
use std::io::Cursor;

use crate::error::{AppError, AppResult};

/// Canonical 112x112 ArcFace reference landmarks (left eye, right eye, nose, left mouth, right mouth).
const ARCFACE_DST: [[f32; 2]; 5] = [
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
];

/// Aligns a face to 112x112 using a 2D similarity transform (rotation + uniform scale + translation)
/// computed from the 5 facial landmarks.
pub fn align_face_112(img: &DynamicImage, src_landmarks: &[[f32; 2]; 5]) -> RgbImage {
    let (a, b, tx, ty) = estimate_similarity_transform(src_landmarks, &ARCFACE_DST);

    // Invert 2x2 similarity matrix [a, -b; b, a] for backward bilinear sampling
    let det = a * a + b * b;
    let inv_det = if det.abs() < 1e-8 { 1.0 } else { 1.0 / det };

    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    let mut out = RgbImage::new(112, 112);

    for dy in 0..112u32 {
        for dx in 0..112u32 {
            let x_shift = dx as f32 - tx;
            let y_shift = dy as f32 - ty;

            let sx = (a * x_shift + b * y_shift) * inv_det;
            let sy = (-b * x_shift + a * y_shift) * inv_det;

            let pixel = bilinear_sample(&rgb, w, h, sx, sy);
            out.put_pixel(dx, dy, pixel);
        }
    }

    out
}

/// Crop the face bounding box with a slight margin and encode as JPEG bytes for profile thumbnails.
pub fn crop_face_jpeg(img: &DynamicImage, bbox: &[f32; 4]) -> AppResult<Vec<u8>> {
    let (img_w, img_h) = img.dimensions();
    let bw = bbox[2] - bbox[0];
    let bh = bbox[3] - bbox[1];
    let pad_x = bw * 0.15;
    let pad_y = bh * 0.15;

    let x1 = (bbox[0] - pad_x).max(0.0) as u32;
    let y1 = (bbox[1] - pad_y).max(0.0) as u32;
    let x2 = (bbox[2] + pad_x).min(img_w as f32) as u32;
    let y2 = (bbox[3] + pad_y).min(img_h as f32) as u32;

    let crop_w = x2.saturating_sub(x1).max(1);
    let crop_h = y2.saturating_sub(y1).max(1);

    let cropped = img.crop_imm(x1, y1, crop_w, crop_h);
    let mut buf = Cursor::new(Vec::new());
    cropped
        .write_to(&mut buf, ImageFormat::Jpeg)
        .map_err(|e| AppError::Ml(format!("Failed to encode face crop JPEG: {e}")))?;

    Ok(buf.into_inner())
}

/// Closed-form 2D similarity transform (Umeyama without reflection):
/// dst_x = a * src_x - b * src_y + tx
/// dst_y = b * src_x + a * src_y + ty
fn estimate_similarity_transform(src: &[[f32; 2]; 5], dst: &[[f32; 2]; 5]) -> (f32, f32, f32, f32) {
    let n = 5.0f32;
    let (mut sx_m, mut sy_m, mut dx_m, mut dy_m) = (0.0, 0.0, 0.0, 0.0);
    for i in 0..5 {
        sx_m += src[i][0];
        sy_m += src[i][1];
        dx_m += dst[i][0];
        dy_m += dst[i][1];
    }
    sx_m /= n;
    sy_m /= n;
    dx_m /= n;
    dy_m /= n;

    let mut num_a = 0.0f32;
    let mut num_b = 0.0f32;
    let mut denom = 0.0f32;

    for i in 0..5 {
        let sx = src[i][0] - sx_m;
        let sy = src[i][1] - sy_m;
        let dx = dst[i][0] - dx_m;
        let dy = dst[i][1] - dy_m;

        num_a += sx * dx + sy * dy;
        num_b += sx * dy - sy * dx;
        denom += sx * sx + sy * sy;
    }

    if denom < 1e-8 {
        return (1.0, 0.0, dx_m - sx_m, dy_m - sy_m);
    }

    let a = num_a / denom;
    let b = num_b / denom;
    let tx = dx_m - (a * sx_m - b * sy_m);
    let ty = dy_m - (b * sx_m + a * sy_m);

    (a, b, tx, ty)
}

fn bilinear_sample(img: &RgbImage, w: u32, h: u32, x: f32, y: f32) -> Rgb<u8> {
    if w == 0 || h == 0 {
        return Rgb([0, 0, 0]);
    }
    let xc = x.clamp(0.0, (w - 1) as f32);
    let yc = y.clamp(0.0, (h - 1) as f32);

    let x0 = xc.floor() as u32;
    let y0 = yc.floor() as u32;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);

    let fx = xc - x0 as f32;
    let fy = yc - y0 as f32;

    let p00 = img.get_pixel(x0, y0);
    let p10 = img.get_pixel(x1, y0);
    let p01 = img.get_pixel(x0, y1);
    let p11 = img.get_pixel(x1, y1);

    let mut rgb = [0u8; 3];
    for c in 0..3 {
        let v = (1.0 - fx) * (1.0 - fy) * p00[c] as f32
            + fx * (1.0 - fy) * p10[c] as f32
            + (1.0 - fx) * fy * p01[c] as f32
            + fx * fy * p11[c] as f32;
        rgb[c] = v.round().clamp(0.0, 255.0) as u8;
    }

    Rgb(rgb)
}

