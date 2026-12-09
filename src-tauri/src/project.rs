use crate::model::{Asset, Project};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read, Write};
use std::path::{Path, PathBuf};

const MAX_PROJECT_BYTES: u64 = 16 * 1024 * 1024;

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
    import_with_progress(path, project, sources, |_, _, _| Ok(()))
}

pub fn import_with_progress(
    path: &Path,
    mut project: Project,
    sources: Vec<String>,
    mut progress: impl FnMut(usize, usize, &str) -> Result<(), String>,
) -> Result<Project, String> {
    project.validate()?;
    let root = media_dir(path)?;
    let mut created = Vec::new();
    let result = (|| {
        let total = sources.len();
        for (index, source) in sources.into_iter().enumerate() {
            let source = Path::new(&source);
            let name = source
                .file_name()
                .ok_or("Image has no filename")?
                .to_string_lossy()
                .to_string();
            let hash = hash_file(source)?;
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
            let image = decode(source)?;
            let format = ImageReader::open(source)
                .and_then(|r| r.with_guessed_format())
                .map_err(|e| format!("Cannot inspect image: {e}"))?
                .format()
                .ok_or("Unknown image format")?;
            let extension = match format {
                ImageFormat::Jpeg => "jpg",
                ImageFormat::Png => "png",
                ImageFormat::WebP => "webp",
                ImageFormat::Tiff => "tiff",
                _ => return Err("Unsupported image format".into()),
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
        for asset in &project.assets {
            let source = managed_path(old, &asset.path)?;
            let destination = root.join(
                Path::new(&asset.path)
                    .file_name()
                    .ok_or("Invalid media path")?,
            );
            let hash = hash_file(&source)?;
            if copy_new(&source, &destination, &hash)? {
                created.push(destination);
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
) -> Result<String, String> {
    let image = decode(&managed_path(project_path, relative)?)?;
    if image.width() != width || image.height() != height {
        return Err(format!("Image dimensions have changed: {relative}"));
    }
    let image = image.thumbnail(512, 512);
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, ImageFormat::Png)
        .map_err(|e| format!("Cannot create preview: {e}"))?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(bytes.into_inner())
    ))
}
