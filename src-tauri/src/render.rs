use crate::model::{Layout, Project};
use crate::project::{decode, managed_path};
use image::codecs::jpeg::{JpegEncoder, PixelDensity};
use image::ExtendedColorType;
use std::io::Write;
use std::path::Path;

const MAX_PIXELS: u64 = 150_000_000;
const SLOT_PROGRESS_UNITS: usize = 1000;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum ExportProgress {
    Rendering { completed: usize, total: usize },
    Encoding,
}

pub fn dimensions(layout: &Layout, dpi: u16) -> Result<(u32, u32), String> {
    if dpi == 0 || dpi > 1200 {
        return Err("DPI must be between 1 and 1200".into());
    }
    let width = (layout.width_cm / 2.54 * f64::from(dpi)).round() as u32;
    let height = (layout.height_cm / 2.54 * f64::from(dpi)).round() as u32;
    if width == 0
        || height == 0
        || width > 65535
        || height > 65535
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("Export dimensions exceed the 150 megapixel limit".into());
    }
    Ok((width, height))
}

#[cfg(test)]
pub fn export(
    project_path: &Path,
    project: &Project,
    layout_id: &str,
    output: &Path,
    dpi: u16,
) -> Result<(), String> {
    export_with_progress(project_path, project, layout_id, output, dpi, |_| Ok(()))
}

pub fn export_with_progress(
    project_path: &Path,
    project: &Project,
    layout_id: &str,
    output: &Path,
    dpi: u16,
    mut progress: impl FnMut(ExportProgress) -> Result<(), String>,
) -> Result<(), String> {
    project.validate()?;
    let layout = project
        .layouts
        .iter()
        .find(|l| l.id == layout_id)
        .ok_or("Layout not found")?;
    if !output.is_absolute() {
        return Err("Export path must be absolute".into());
    }
    let parent = output.parent().ok_or("Export has no parent folder")?;
    let parent = parent
        .canonicalize()
        .map_err(|e| format!("Cannot access export folder: {e}"))?;
    let output = parent.join(output.file_name().ok_or("Export has no filename")?);
    let project_canonical = project_path
        .canonicalize()
        .map_err(|e| format!("Cannot access project: {e}"))?;
    if output == project_canonical
        || project_path
            .parent()
            .and_then(|p| p.join("Media").canonicalize().ok())
            .is_some_and(|p| parent == p)
    {
        return Err("Cannot export over the project or into its Media folder".into());
    }
    let extension = output
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["png", "jpg", "jpeg"].contains(&extension.as_str()) {
        return Err("Export must be PNG or JPEG".into());
    }
    let (width, height) = dimensions(layout, dpi)?;
    let background = [
        u8::from_str_radix(&layout.border_color[1..3], 16).map_err(|e| e.to_string())?,
        u8::from_str_radix(&layout.border_color[3..5], 16).map_err(|e| e.to_string())?,
        u8::from_str_radix(&layout.border_color[5..7], 16).map_err(|e| e.to_string())?,
    ];
    let len = width as usize * height as usize * 3;
    let mut pixels = Vec::new();
    pixels
        .try_reserve_exact(len)
        .map_err(|_| "Not enough memory for export")?;
    for _ in 0..width as usize * height as usize {
        pixels.extend_from_slice(&background);
    }

    let border = layout.border_mm / 25.4 * f64::from(dpi);
    let total = layout.slots.len() * SLOT_PROGRESS_UNITS;
    if total > 0 {
        progress(ExportProgress::Rendering {
            completed: 0,
            total,
        })?;
    }
    for (index, slot) in layout.slots.iter().enumerate() {
        let x0 = (slot.x * f64::from(width)).round().max(0.0) as u32;
        let y0 = (slot.y * f64::from(height)).round().max(0.0) as u32;
        let x1 = ((slot.x + slot.w) * f64::from(width))
            .round()
            .min(f64::from(width)) as u32;
        let y1 = ((slot.y + slot.h) * f64::from(height))
            .round()
            .min(f64::from(height)) as u32;
        for y in y0..y1 {
            for x in x0..x1 {
                let i = (y as usize * width as usize + x as usize) * 3;
                pixels[i..i + 3].copy_from_slice(&background);
            }
        }
        let Some(asset_id) = &slot.asset_id else {
            progress(ExportProgress::Rendering {
                completed: (index + 1) * SLOT_PROGRESS_UNITS,
                total,
            })?;
            continue;
        };
        let asset = project
            .assets
            .iter()
            .find(|a| &a.id == asset_id)
            .ok_or("Image not found")?;
        let image = decode(&managed_path(project_path, &asset.path)?)?.to_rgba8();
        if image.width() != asset.width || image.height() != asset.height {
            return Err(format!("Image dimensions have changed: {}", asset.path));
        }
        let inset = border / 2.0;
        let left = (f64::from(x0) + inset).max(border).ceil() as u32;
        let top = (f64::from(y0) + inset).max(border).ceil() as u32;
        let right = (f64::from(x1) - inset)
            .min(f64::from(width) - border)
            .floor()
            .max(0.0) as u32;
        let bottom = (f64::from(y1) - inset)
            .min(f64::from(height) - border)
            .floor()
            .max(0.0) as u32;
        if right <= left || bottom <= top {
            progress(ExportProgress::Rendering {
                completed: (index + 1) * SLOT_PROGRESS_UNITS,
                total,
            })?;
            continue;
        }
        let w = f64::from(right - left);
        let h = f64::from(bottom - top);
        let (sin, cos) = slot.rotation.to_radians().sin_cos();
        let iw = f64::from(image.width());
        let ih = f64::from(image.height());
        let need_w = w * cos.abs() + h * sin.abs();
        let need_h = w * sin.abs() + h * cos.abs();
        let scale = (need_w / iw).max(need_h / ih) * slot.zoom;
        let cx = iw / 2.0 + slot.pan_x * ((iw - need_w / scale) / 2.0).max(0.0);
        let cy = ih / 2.0 + slot.pan_y * ((ih - need_h / scale) / 2.0).max(0.0);
        for y in top..bottom {
            for x in left..right {
                let dx = f64::from(x - left) + 0.5 - w / 2.0;
                let dy = f64::from(y - top) + 0.5 - h / 2.0;
                let sx = ((dx * cos + dy * sin) / scale + cx - 0.5).clamp(0.0, iw - 1.0);
                let sy = ((-dx * sin + dy * cos) / scale + cy - 0.5).clamp(0.0, ih - 1.0);
                let x0 = sx.floor() as u32;
                let y0 = sy.floor() as u32;
                let x1 = (x0 + 1).min(image.width() - 1);
                let y1 = (y0 + 1).min(image.height() - 1);
                let fx = sx - f64::from(x0);
                let fy = sy - f64::from(y0);
                let samples = [
                    (image.get_pixel(x0, y0).0, (1.0 - fx) * (1.0 - fy)),
                    (image.get_pixel(x1, y0).0, fx * (1.0 - fy)),
                    (image.get_pixel(x0, y1).0, (1.0 - fx) * fy),
                    (image.get_pixel(x1, y1).0, fx * fy),
                ];
                let i = (y as usize * width as usize + x as usize) * 3;
                for c in 0..3 {
                    let value: f64 = samples
                        .iter()
                        .map(|(pixel, weight)| {
                            let alpha = f64::from(pixel[3]) / 255.0;
                            weight
                                * (f64::from(pixel[c]) * alpha
                                    + f64::from(background[c]) * (1.0 - alpha))
                        })
                        .sum();
                    pixels[i + c] = value.round().clamp(0.0, 255.0) as u8;
                }
            }
            if (y - top + 1) % 64 == 0 && y + 1 < bottom {
                let completed = index * SLOT_PROGRESS_UNITS
                    + (y - top + 1) as usize * SLOT_PROGRESS_UNITS / (bottom - top) as usize;
                progress(ExportProgress::Rendering { completed, total })?;
            }
        }
        progress(ExportProgress::Rendering {
            completed: (index + 1) * SLOT_PROGRESS_UNITS,
            total,
        })?;
    }
    progress(ExportProgress::Encoding)?;
    let mut temp = tempfile::NamedTempFile::new_in(&parent)
        .map_err(|e| format!("Cannot stage export: {e}"))?;
    if extension == "png" {
        let mut encoder = png::Encoder::new(temp.as_file_mut(), width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let pixels_per_meter = (f64::from(dpi) / 0.0254).round() as u32;
        encoder.set_pixel_dims(Some(png::PixelDimensions {
            xppu: pixels_per_meter,
            yppu: pixels_per_meter,
            unit: png::Unit::Meter,
        }));
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("Cannot write PNG: {e}"))?;
        writer
            .write_image_data(&pixels)
            .map_err(|e| format!("Cannot write PNG: {e}"))?;
        writer
            .finish()
            .map_err(|e| format!("Cannot finish PNG: {e}"))?;
    } else {
        let mut encoder = JpegEncoder::new_with_quality(temp.as_file_mut(), 100);
        encoder.set_pixel_density(PixelDensity::dpi(dpi));
        encoder
            .encode(&pixels, width, height, ExtendedColorType::Rgb8)
            .map_err(|e| format!("Cannot write JPEG: {e}"))?;
    }
    temp.flush()
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| format!("Cannot flush export: {e}"))?;
    temp.persist(&output)
        .map_err(|e| format!("Cannot publish export: {}", e.error))?;
    Ok(())
}
