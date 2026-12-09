use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Component, Path};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub id: String,
    pub asset_id: Option<String>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub locked: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub id: String,
    pub name: String,
    pub pieces: u32,
    pub width_cm: f64,
    pub height_cm: f64,
    pub border_mm: f64,
    pub border_color: String,
    pub slots: Vec<Slot>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32,
    pub assets: Vec<Asset>,
    pub layouts: Vec<Layout>,
}

pub fn valid_media_path(path: &str) -> bool {
    let mut parts = Path::new(path).components();
    matches!(parts.next(), Some(Component::Normal(name)) if name == "Media")
        && matches!(parts.next(), Some(Component::Normal(_)))
        && parts.next().is_none()
        && !path.contains('\\')
}

impl Project {
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err("Unsupported project version".into());
        }
        let mut ids = HashSet::new();
        for asset in &self.assets {
            if asset.id.is_empty()
                || !ids.insert(&asset.id)
                || !valid_media_path(&asset.path)
                || asset.width == 0
                || asset.height == 0
            {
                return Err("Invalid or duplicate project asset".into());
            }
        }
        let mut layout_ids = HashSet::new();
        for layout in &self.layouts {
            if layout.id.is_empty()
                || !layout_ids.insert(&layout.id)
                || !layout.width_cm.is_finite()
                || !(1.0..=200.0).contains(&layout.width_cm)
                || !layout.height_cm.is_finite()
                || !(1.0..=200.0).contains(&layout.height_cm)
                || !layout.border_mm.is_finite()
                || !(0.0..=100.0).contains(&layout.border_mm)
                || layout.border_color.len() != 7
                || !layout.border_color.starts_with('#')
                || !layout.border_color[1..]
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit())
            {
                return Err("Invalid layout settings".into());
            }
            let mut slot_ids = HashSet::new();
            for slot in &layout.slots {
                if slot.id.is_empty()
                    || !slot_ids.insert(&slot.id)
                    || slot.asset_id.as_ref().is_some_and(|id| !ids.contains(id))
                    || ![
                        slot.x,
                        slot.y,
                        slot.w,
                        slot.h,
                        slot.rotation,
                        slot.zoom,
                        slot.pan_x,
                        slot.pan_y,
                    ]
                    .iter()
                    .all(|v| v.is_finite())
                    || !(0.0..=1.0).contains(&slot.x)
                    || !(0.0..=1.0).contains(&slot.y)
                    || slot.w <= 0.0
                    || slot.h <= 0.0
                    || slot.x + slot.w > 1.000001
                    || slot.y + slot.h > 1.000001
                    || !(1.0..=20.0).contains(&slot.zoom)
                    || !(-1.0..=1.0).contains(&slot.pan_x)
                    || !(-1.0..=1.0).contains(&slot.pan_y)
                {
                    return Err("Invalid slot geometry or image reference".into());
                }
            }
        }
        Ok(())
    }
}
