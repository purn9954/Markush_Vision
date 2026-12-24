use image::{Rgb, RgbImage};

pub const BLUR_THRESHOLD: f32 = 45.0;

#[derive(Debug, Clone, Copy)]
pub struct FaceQuality {
    pub blur_score: f32,     // Laplacian variance (higher = sharper)
    pub symmetry_score: f32, // 0.0..=1.0 (higher = more frontal)
    pub overall_score: f32,  // Combined quality score for avatar & best-frame selection
    pub is_blurry: bool,
}

/// Computes Laplacian variance on a 112x112 aligned face crop.
/// Typical sharp face: > 80.0; motion-blurred face: < 45.0.
pub fn laplacian_variance(rgb: &RgbImage) -> f32 {
    let (w, h) = rgb.dimensions();
    if w < 3 || h < 3 {
        return 0.0;
    }

    let mut luma = vec![0.0f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let p = rgb.get_pixel(x, y);
            luma[(y * w + x) as usize] =
                0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32;
        }
    }

    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0.0f64;

    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let idx = (y * w + x) as usize;
            let lap = luma[idx - w as usize]
                + luma[idx + w as usize]
                + luma[idx - 1]
                + luma[idx + 1]
                - 4.0 * luma[idx];
            let val = lap as f64;
            sum += val;
            sum_sq += val * val;
            count += 1.0;
        }
    }

    if count <= 0.0 {
        return 0.0;
    }

    let mean = sum / count;
    ((sum_sq / count) - mean * mean).max(0.0) as f32
}

/// Estimates frontal pose symmetry from 5 facial landmarks:
/// [left_eye, right_eye, nose, left_mouth, right_mouth].
pub fn estimate_pose_symmetry(landmarks: &[[f32; 2]; 5]) -> f32 {
    let le = landmarks[0];
    let re = landmarks[1];
    let nose = landmarks[2];

    let eye_dist = ((re[0] - le[0]).powi(2) + (re[1] - le[1]).powi(2)).sqrt();
    if eye_dist < 1e-3 {
        return 0.0;
    }

    let mid_eye_x = (le[0] + re[0]) * 0.5;
    let yaw_offset = (nose[0] - mid_eye_x).abs() / eye_dist;
    (1.0 - yaw_offset * 1.5).clamp(0.0, 1.0)
}

pub fn compute_face_quality(
    aligned_112: &RgbImage,
    bbox: &[f32; 4],
    det_conf: f32,
    landmarks: &[[f32; 2]; 5],
) -> FaceQuality {
    let blur_score = laplacian_variance(aligned_112);
    let symmetry_score = estimate_pose_symmetry(landmarks);

    let bw = (bbox[2] - bbox[0]).max(1.0);
    let bh = (bbox[3] - bbox[1]).max(1.0);
    let size_norm = ((bw * bh).sqrt() / 160.0).clamp(0.1, 1.5);
    let blur_norm = (blur_score / 120.0).clamp(0.05, 1.5);

    let overall_score =
        0.40 * blur_norm + 0.30 * symmetry_score + 0.20 * size_norm + 0.10 * det_conf;

    FaceQuality {
        blur_score,
        symmetry_score,
        overall_score,
        is_blurry: blur_score < BLUR_THRESHOLD,
    }
}

/// Mild 3x3 unsharp mask to sharpen blurry faces before ArcFace embedding extraction.
pub fn unsharp_mask_mild(rgb: &RgbImage, amount: f32) -> RgbImage {
    let (w, h) = rgb.dimensions();
    let mut out = rgb.clone();
    if w < 3 || h < 3 {
        return out;
    }

    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let mut res = [0u8; 3];
            for c in 0..3 {
                let center = rgb.get_pixel(x, y)[c] as f32;
                let blur = (rgb.get_pixel(x - 1, y)[c] as f32
                    + rgb.get_pixel(x + 1, y)[c] as f32
                    + rgb.get_pixel(x, y - 1)[c] as f32
                    + rgb.get_pixel(x, y + 1)[c] as f32
                    + center * 4.0)
                    / 8.0;
                let sharpened = center + amount * (center - blur);
                res[c] = sharpened.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x, y, Rgb(res));
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_laplacian_sharp_vs_flat() {
        let flat = RgbImage::from_pixel(32, 32, Rgb([128, 128, 128]));
        assert!(laplacian_variance(&flat) < 1e-3);

        let mut checkerboard = RgbImage::new(32, 32);
        for y in 0..32 {
            for x in 0..32 {
                let v = if (x + y) % 2 == 0 { 220 } else { 30 };
                checkerboard.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        assert!(laplacian_variance(&checkerboard) > 1000.0);
    }

    #[test]
    fn test_pose_symmetry_frontal() {
        let frontal = [
            [30.0, 40.0],
            [70.0, 40.0],
            [50.0, 60.0],
            [35.0, 80.0],
            [65.0, 80.0],
        ];
        assert!(estimate_pose_symmetry(&frontal) > 0.95);
    }
}

