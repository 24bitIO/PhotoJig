use crate::model::{Asset, Project};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read, Write};
use std::path::{Path, PathBuf};

const MAX_PROJECT_BYTES: u64 = 16 * 1024 * 1024;
const PREVIEW_SIZE: u32 = 512;
const PREVIEW_DIR: &str = ".photojig-previews";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportTarget {
    pub layout_id: String,
    pub slot_id: String,
}

fn project_dir(path: &Path) -> Result<&Path, String> {
    if !path.is_absolute() {
        return Err("Project path must be absolute".into());
    }
    path.parent()
        .ok_or_else(|| "Project has no parent directory".into())
}

fn media_dir(path: &Path) -> Result<PathBuf, String> {
    let dir = project_dir(path)?.join("Media");
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.is_dir() && !m.file_type().is_symlink() => {}
        Ok(_) => return Err("Media must be a real directory, not a file or symlink".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&dir).map_err(|e| format!("Cannot create Media folder: {e}"))?
        }
        Err(e) => return Err(format!("Cannot inspect Media folder: {e}")),
    }
    Ok(dir)
}

pub fn managed_path(project_path: &Path, relative: &str) -> Result<PathBuf, String> {
    if !crate::model::valid_media_path(relative) {
        return Err("Invalid media path".into());
    }
    let root = project_dir(project_path)?.join("Media");
    let metadata =
        fs::symlink_metadata(&root).map_err(|e| format!("Cannot access Media folder: {e}"))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Media must be a real directory".into());
    }
    let path = project_dir(project_path)?.join(relative);
    let metadata =
        fs::symlink_metadata(&path).map_err(|e| format!("Missing media {relative}: {e}"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!("Media is not a regular file: {relative}"));
    }
    Ok(path)
}

fn preview_dir(project_path: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let dir = project_dir(project_path)?.join("Media").join(PREVIEW_DIR);
    if create {
        match fs::create_dir(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Cannot create preview folder: {e}")),
        }
    }
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.is_dir() && !m.file_type().is_symlink() => Ok(Some(dir)),
        Ok(_) => Err("Preview folder must be a real directory, not a file or symlink".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !create => Ok(None),
        Err(e) => Err(format!("Cannot inspect preview folder: {e}")),
    }
}

fn preview_name(relative: &str, source: &Path, width: u32, height: u32) -> Result<String, String> {
    let metadata = fs::metadata(source).map_err(|e| format!("Cannot inspect image: {e}"))?;
    let modified = metadata
        .modified()
        .map_err(|e| format!("Cannot inspect image modification time: {e}"))?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| format!("Invalid image modification time: {e}"))?;
    let key = format!(
        "v2\0{relative}\0{}\0{}\0{}\0{width}\0{height}",
        metadata.len(),
        modified.as_secs(),
        modified.subsec_nanos()
    );
    Ok(format!("{:x}.png", Sha256::digest(key.as_bytes())))
}

fn read_preview(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => fs::read(path)
            .map(Some)
            .map_err(|e| format!("Cannot read preview {}: {e}", path.display())),
        Ok(_) => Err(format!("Preview is not a regular file: {}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot inspect preview {}: {e}", path.display())),
    }
}

pub fn read(path: &Path) -> Result<Project, String> {
    project_dir(path)?;
    let file = File::open(path).map_err(|e| format!("Cannot open project: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_PROJECT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read project: {e}"))?;
    if bytes.len() as u64 > MAX_PROJECT_BYTES {
        return Err("Project exceeds 16 MiB".into());
    }
    let project: Project =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid project: {e}"))?;
    project.validate()?;
    Ok(project)
}

pub fn write(path: &Path, project: &Project) -> Result<(), String> {
    project.validate()?;
    let dir = project_dir(path)?;
    if dir.file_name().is_some_and(|name| name == "Media") {
        return Err("Cannot save a project inside a Media folder".into());
    }
    let bytes =
        serde_json::to_vec_pretty(project).map_err(|e| format!("Cannot serialize project: {e}"))?;
    if bytes.len() as u64 > MAX_PROJECT_BYTES {
        return Err("Project exceeds 16 MiB".into());
    }
    let mut staged =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("Cannot stage project: {e}"))?;
    staged
        .write_all(&bytes)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|e| format!("Cannot write project: {e}"))?;
    staged
        .persist(path)
        .map_err(|e| format!("Cannot publish project: {}", e.error))?;
    Ok(())
}

pub fn decode(path: &Path) -> Result<DynamicImage, String> {
    let mut decoder = ImageReader::open(path)
        .and_then(|r| r.with_guessed_format())
        .map_err(|e| format!("Cannot read image {}: {e}", path.display()))?
        .into_decoder()
        .map_err(|e| format!("Unsupported image {}: {e}", path.display()))?;
    let orientation = decoder
        .orientation()
        .map_err(|e| format!("Cannot read image orientation: {e}"))?;
    let mut image =
        DynamicImage::from_decoder(decoder).map_err(|e| format!("Cannot decode image: {e}"))?;
    image.apply_orientation(orientation);
    Ok(image)
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = BufReader::new(File::open(path).map_err(|e| format!("Cannot open image: {e}"))?);
    let mut hash = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        let count = file
            .read(&mut buf)
            .map_err(|e| format!("Cannot read image: {e}"))?;
        if count == 0 {
            break;
        }
        hash.update(&buf[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn copy_new(source: &Path, target: &Path, hash: &str) -> Result<bool, String> {
    match fs::symlink_metadata(target) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            if hash_file(target)? == hash {
                return Ok(false);
            }
            return Err(format!("Media filename conflict: {}", target.display()));
        }
        Ok(_) => {
            return Err(format!(
                "Media destination is not a regular file: {}",
                target.display()
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Cannot inspect media destination: {e}")),
    }
    let mut temp =
        tempfile::NamedTempFile::new_in(target.parent().ok_or("Missing destination folder")?)
            .map_err(|e| format!("Cannot stage image: {e}"))?;
    let mut input = File::open(source).map_err(|e| format!("Cannot open image: {e}"))?;
    std::io::copy(&mut input, &mut temp).map_err(|e| format!("Cannot copy image: {e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("Cannot flush image: {e}"))?;
    if hash_file(temp.path())? != hash {
        return Err("Image changed while copying".into());
    }
    match temp.persist_noclobber(target) {
        Ok(_) => Ok(true),
        Err(e) => Err(format!("Cannot publish image: {}", e.error)),
    }
}

fn rollback(created: &[PathBuf], error: String) -> String {
    let failures: Vec<String> = created
        .iter()
        .filter_map(|path| {
            fs::remove_file(path)
                .err()
                .map(|e| format!("{}: {e}", path.display()))
        })
        .collect();
    if failures.is_empty() {
        error
    } else {
        format!("{error}; cleanup failed: {}", failures.join(", "))
    }
}

#[cfg(test)]
pub fn import(path: &Path, project: Project, sources: Vec<String>) -> Result<Project, String> {
    import_with_progress(path, project, sources, None, |_, _, _| Ok(()))
}

pub fn import_with_progress(
    path: &Path,
    mut project: Project,
    sources: Vec<String>,
    target: Option<ImportTarget>,
    mut progress: impl FnMut(usize, usize, &str) -> Result<(), String>,
) -> Result<Project, String> {
    project.validate()?;
    if let Some(target) = &target {
        if sources.len() != 1 {
            return Err("Drop one image at a time onto a slot".into());
        }
        if !project.layouts.iter().any(|layout| {
            layout.id == target.layout_id
                && layout.slots.iter().any(|slot| slot.id == target.slot_id)
        }) {
            return Err("The target slot no longer exists".into());
        }
    }
    let root = media_dir(path)?;
    let mut created = Vec::new();
    let result = (|| {
        let total = sources.len();
        let mut target_asset = None;
        for (index, source) in sources.into_iter().enumerate() {
            let source = Path::new(&source);
            let name = source
                .file_name()
                .ok_or("Image has no filename")?
                .to_string_lossy()
                .to_string();
            let metadata =
                fs::metadata(source).map_err(|e| format!("Cannot inspect {name}: {e}"))?;
            if !metadata.is_file() {
                return Err(format!("{name} is not a regular image file"));
            }
            let hash = hash_file(source)?;
            if target.is_some() {
                target_asset = Some(hash.clone());
            }
            if let Some(asset) = project.assets.iter().find(|a| a.id == hash) {
                let filename = Path::new(&asset.path)
                    .file_name()
                    .ok_or("Invalid media path")?;
                let destination = root.join(filename);
                if copy_new(source, &destination, &hash)? {
                    created.push(destination);
                }
                progress(index + 1, total, &name)?;
                continue;
            }
            let image = decode(source).map_err(|error| format!("{name}: {error}"))?;
            let format = ImageReader::open(source)
                .and_then(|r| r.with_guessed_format())
                .map_err(|e| format!("Cannot inspect image: {e}"))?
                .format()
                .ok_or_else(|| format!("{name}: unknown image format"))?;
            let extension = match format {
                ImageFormat::Jpeg => "jpg",
                ImageFormat::Png => "png",
                ImageFormat::WebP => "webp",
                ImageFormat::Tiff => "tiff",
                _ => return Err(format!("{name}: unsupported image format")),
            };
            let filename = format!("{hash}.{extension}");
            let destination = root.join(&filename);
            if copy_new(source, &destination, &hash)? {
                created.push(destination);
            }
            project.assets.push(Asset {
                id: hash,
                name: name.clone(),
                path: format!("Media/{filename}"),
                width: image.width(),
                height: image.height(),
            });
            progress(index + 1, total, &name)?;
        }
        if let Some(target) = &target {
            let slot = project
                .layouts
                .iter_mut()
                .find(|layout| layout.id == target.layout_id)
                .and_then(|layout| {
                    layout
                        .slots
                        .iter_mut()
                        .find(|slot| slot.id == target.slot_id)
                })
                .ok_or("The target slot no longer exists")?;
            slot.asset_id = Some(target_asset.ok_or("No image was imported")?);
            slot.rotation = 0.0;
            slot.zoom = 1.0;
            slot.pan_x = 0.0;
            slot.pan_y = 0.0;
        }
        write(path, &project)?;
        Ok(project)
    })();
    result.map_err(|e| rollback(&created, e))
}

pub fn save_as(old: &Path, new: &Path, project: &Project) -> Result<(), String> {
    project.validate()?;
    if project_dir(old)? == project_dir(new)? {
        return write(new, project);
    }
    let root = media_dir(new)?;
    let mut created = Vec::new();
    let result = (|| {
        let old_previews = preview_dir(old, false)?;
        for asset in &project.assets {
            let source = managed_path(old, &asset.path)?;
            let destination = root.join(
                Path::new(&asset.path)
                    .file_name()
                    .ok_or("Invalid media path")?,
            );
            let hash = hash_file(&source)?;
            if copy_new(&source, &destination, &hash)? {
                created.push(destination.clone());
            }
            if let Some(old_previews) = &old_previews {
                let old_preview = old_previews.join(preview_name(
                    &asset.path,
                    &source,
                    asset.width,
                    asset.height,
                )?);
                if read_preview(&old_preview)?.is_some() {
                    let new_previews = preview_dir(new, true)?.ok_or("Missing preview folder")?;
                    let new_preview = new_previews.join(preview_name(
                        &asset.path,
                        &destination,
                        asset.width,
                        asset.height,
                    )?);
                    let preview_hash = hash_file(&old_preview)?;
                    if copy_new(&old_preview, &new_preview, &preview_hash)? {
                        created.push(new_preview);
                    }
                }
            }
        }
        write(new, project)
    })();
    result.map_err(|e| rollback(&created, e))
}

pub fn thumbnail(
    project_path: &Path,
    relative: &str,
    width: u32,
    height: u32,
    regenerate: bool,
) -> Result<String, String> {
    let source = managed_path(project_path, relative)?;
    let name = preview_name(relative, &source, width, height)?;
    let dir = preview_dir(project_path, true)?.ok_or("Missing preview folder")?;
    let path = dir.join(&name);
    let existing = read_preview(&path)?;
    if !regenerate {
        if let Some(bytes) = existing {
            return Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)));
        }
    }
    let image = decode(&source)?;
    if image.width() != width || image.height() != height {
        return Err(format!("Image dimensions have changed: {relative}"));
    }
    if preview_name(relative, &source, width, height)? != name {
        return Err(format!("Image changed while preparing preview: {relative}"));
    }
    let image = image.thumbnail(PREVIEW_SIZE, PREVIEW_SIZE);
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, ImageFormat::Png)
        .map_err(|e| format!("Cannot create preview: {e}"))?;
    let bytes = bytes.into_inner();
    let mut staged =
        tempfile::NamedTempFile::new_in(&dir).map_err(|e| format!("Cannot stage preview: {e}"))?;
    staged
        .write_all(&bytes)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|e| format!("Cannot write preview: {e}"))?;
    if regenerate {
        staged
            .persist(&path)
            .map_err(|e| format!("Cannot replace preview: {}", e.error))?;
    } else {
        match staged.persist_noclobber(&path) {
            Ok(_) => {}
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                let cached = read_preview(&path)?.ok_or("Preview disappeared while saving")?;
                return Ok(format!("data:image/png;base64,{}", STANDARD.encode(cached)));
            }
            Err(e) => return Err(format!("Cannot publish preview: {}", e.error)),
        }
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
