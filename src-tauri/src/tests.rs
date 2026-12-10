use crate::{
    model::{Layout, Project, Slot},
    project, render,
};
use image::{GenericImageView, Rgb, RgbImage};
use std::fs;
use std::path::Path;

fn project() -> Project {
    Project {
        version: 1,
        assets: vec![],
        layouts: vec![Layout {
            id: "layout".into(),
            name: "Layout".into(),
            pieces: 49,
            width_cm: 2.54,
            height_cm: 1.27,
            border_mm: 0.0,
            border_color: "#ffffff".into(),
            slots: vec![],
        }],
    }
}

fn photo(path: &Path, color: [u8; 3]) {
    RgbImage::from_pixel(8, 8, Rgb(color)).save(path).unwrap();
}

#[test]
fn import_deduplicates_content_and_save_as_is_portable() {
    let source = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let red = source.path().join("red.png");
    let duplicate = source.path().join("duplicate.png");
    photo(&red, [255, 0, 0]);
    fs::copy(&red, &duplicate).unwrap();
    let old = source.path().join("original.photojig");
    let new = destination.path().join("copy.photojig");
    project::write(&old, &project()).unwrap();
    let imported = project::import(
        &old,
        project(),
        vec![
            red.to_string_lossy().into(),
            duplicate.to_string_lossy().into(),
        ],
    )
    .unwrap();
    assert_eq!(imported.assets.len(), 1);
    project::save_as(&old, &new, &imported).unwrap();
    assert!(red.exists());
    assert!(project::managed_path(&new, &imported.assets[0].path)
        .unwrap()
        .exists());
    assert_eq!(
        project::read(&new).unwrap().assets[0].id,
        imported.assets[0].id
    );
    fs::remove_file(project::managed_path(&old, &imported.assets[0].path).unwrap()).unwrap();
    let restored = project::import(&old, imported, vec![red.to_string_lossy().into()]).unwrap();
    assert_eq!(restored.assets.len(), 1);
    assert!(project::managed_path(&old, &restored.assets[0].path).is_ok());
}

#[test]
fn failed_import_keeps_previous_project_and_removes_new_files() {
    let dir = tempfile::tempdir().unwrap();
    let red = dir.path().join("red.png");
    photo(&red, [255, 0, 0]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let previous = fs::read(&path).unwrap();
    assert!(project::import(
        &path,
        project(),
        vec![
            red.to_string_lossy().into(),
            dir.path().join("missing.png").to_string_lossy().into()
        ]
    )
    .is_err());
    assert_eq!(fs::read(path).unwrap(), previous);
    assert_eq!(fs::read_dir(dir.path().join("Media")).unwrap().count(), 0);
    assert!(red.exists());
}

#[test]
fn import_rejects_unsupported_files_and_directories_without_partial_changes() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    let unsupported = dir.path().join("notes.txt");
    let folder = dir.path().join("folder");
    photo(&image, [255, 0, 0]);
    fs::write(&unsupported, b"not an image").unwrap();
    fs::create_dir(&folder).unwrap();
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let previous = fs::read(&path).unwrap();
    for rejected in [&unsupported, &folder] {
        let error = project::import(
            &path,
            project(),
            vec![
                image.to_string_lossy().into(),
                rejected.to_string_lossy().into(),
            ],
        )
        .unwrap_err();
        assert!(
            error.contains(rejected.file_name().unwrap().to_str().unwrap()),
            "{error}"
        );
        assert_eq!(fs::read(&path).unwrap(), previous);
        assert_eq!(fs::read_dir(dir.path().join("Media")).unwrap().count(), 0);
    }
}

#[test]
fn import_into_slot_persists_replacement_and_reuses_existing_media() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    photo(&image, [20, 40, 60]);
    let path = dir.path().join("project.photojig");
    let mut initial = project();
    initial.layouts[0].slots.push(Slot {
        id: "slot".into(),
        asset_id: None,
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
        rotation: 30.0,
        zoom: 2.0,
        pan_x: 0.3,
        pan_y: -0.2,
        locked: true,
    });
    project::write(&path, &initial).unwrap();
    let source = image.to_string_lossy().to_string();
    let target = || {
        Some(project::ImportTarget {
            layout_id: "layout".into(),
            slot_id: "slot".into(),
        })
    };
    let imported =
        project::import_with_progress(&path, initial, vec![source.clone()], target(), |_, _, _| {
            Ok(())
        })
        .unwrap();
    let slot = &imported.layouts[0].slots[0];
    assert_eq!(
        slot.asset_id.as_deref(),
        Some(imported.assets[0].id.as_str())
    );
    assert_eq!(
        (
            slot.rotation,
            slot.zoom,
            slot.pan_x,
            slot.pan_y,
            slot.locked
        ),
        (0.0, 1.0, 0.0, 0.0, true)
    );
    assert_eq!(
        project::read(&path).unwrap().layouts[0].slots[0].asset_id,
        slot.asset_id
    );
    let reused =
        project::import_with_progress(&path, imported, vec![source], target(), |_, _, _| Ok(()))
            .unwrap();
    assert_eq!(reused.assets.len(), 1);
    assert_eq!(
        reused.layouts[0].slots[0].asset_id.as_deref(),
        Some(reused.assets[0].id.as_str())
    );
}

#[test]
fn slot_import_rejects_invalid_targets_and_bad_images_without_changes() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    let bad = dir.path().join("bad.txt");
    photo(&image, [1, 2, 3]);
    fs::write(&bad, b"not an image").unwrap();
    let path = dir.path().join("project.photojig");
    let mut initial = project();
    initial.layouts[0].slots.push(Slot {
        id: "slot".into(),
        asset_id: None,
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
        rotation: 0.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    project::write(&path, &initial).unwrap();
    let previous = fs::read(&path).unwrap();
    let target = |slot: &str| {
        Some(project::ImportTarget {
            layout_id: "layout".into(),
            slot_id: slot.into(),
        })
    };
    let source = image.to_string_lossy().to_string();
    for (sources, destination) in [
        (vec![source.clone(), source.clone()], target("slot")),
        (vec![source], target("missing")),
        (vec![bad.to_string_lossy().into()], target("slot")),
    ] {
        assert!(project::import_with_progress(
            &path,
            initial.clone(),
            sources,
            destination,
            |_, _, _| Ok(())
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), previous);
    }
}

#[test]
fn import_reports_each_photo_and_progress_failure_rolls_back() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first.png");
    let second = dir.path().join("second.png");
    photo(&first, [255, 0, 0]);
    photo(&second, [0, 0, 255]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let previous = fs::read(&path).unwrap();
    let mut updates = Vec::new();
    let result = project::import_with_progress(
        &path,
        project(),
        vec![
            first.to_string_lossy().into(),
            second.to_string_lossy().into(),
        ],
        None,
        |completed, total, name| {
            updates.push((completed, total, name.to_owned()));
            if completed == 2 {
                Err("Progress channel failed".into())
            } else {
                Ok(())
            }
        },
    );
    assert!(result.unwrap_err().contains("Progress channel failed"));
    assert_eq!(
        updates,
        vec![(1, 2, "first.png".into()), (2, 2, "second.png".into())]
    );
    assert_eq!(fs::read(path).unwrap(), previous);
    assert_eq!(fs::read_dir(dir.path().join("Media")).unwrap().count(), 0);
}

#[test]
fn preview_returns_a_decodable_png_for_imported_media() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    photo(&image, [20, 40, 60]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let imported = project::import(&path, project(), vec![image.to_string_lossy().into()]).unwrap();
    let asset = &imported.assets[0];
    let preview = project::thumbnail(&path, &asset.path, asset.width, asset.height, false).unwrap();
    let bytes = STANDARD
        .decode(preview.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    assert_eq!(
        image::load_from_memory(&bytes)
            .unwrap()
            .to_rgb8()
            .get_pixel(0, 0)
            .0,
        [20, 40, 60]
    );
}

#[test]
fn previews_are_cached_reused_and_regenerated_when_media_changes() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("large.png");
    RgbImage::from_pixel(2400, 1200, Rgb([20, 40, 60]))
        .save(&image)
        .unwrap();
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let imported = project::import(&path, project(), vec![image.to_string_lossy().into()]).unwrap();
    let asset = &imported.assets[0];
    let managed = project::managed_path(&path, &asset.path).unwrap();
    let metadata = fs::metadata(&managed).unwrap();
    let modified = metadata
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let old_key = format!(
        "v1\0{}\0{}\0{}\0{}\0{}\0{}",
        asset.path,
        metadata.len(),
        modified.as_secs(),
        modified.subsec_nanos(),
        asset.width,
        asset.height
    );
    let cache_dir = dir.path().join("Media/.photojig-previews");
    fs::create_dir(&cache_dir).unwrap();
    let old_cache = cache_dir.join(format!("{:x}.png", Sha256::digest(old_key.as_bytes())));
    fs::write(&old_cache, b"old larger preview").unwrap();
    let first = project::thumbnail(&path, &asset.path, asset.width, asset.height, false).unwrap();
    let bytes = STANDARD
        .decode(first.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    assert_eq!(
        image::load_from_memory(&bytes).unwrap().dimensions(),
        (512, 256)
    );
    let cache = fs::read_dir(&cache_dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path != &old_cache)
        .unwrap();
    assert_eq!(fs::read(&cache).unwrap(), bytes);
    assert_eq!(fs::read(&old_cache).unwrap(), b"old larger preview");

    fs::write(&cache, b"cached data").unwrap();
    let reused = project::thumbnail(&path, &asset.path, asset.width, asset.height, false).unwrap();
    assert_eq!(
        STANDARD
            .decode(reused.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap(),
        b"cached data"
    );
    project::thumbnail(&path, &asset.path, asset.width, asset.height, true).unwrap();
    assert!(image::open(&cache).is_ok());

    RgbImage::from_pixel(16, 8, Rgb([1, 2, 3]))
        .save(&managed)
        .unwrap();
    assert!(
        project::thumbnail(&path, &asset.path, asset.width, asset.height, false)
            .unwrap_err()
            .contains("dimensions have changed")
    );
}

#[test]
fn save_as_copies_cached_previews_for_the_new_media_files() {
    let source = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let image = source.path().join("photo.png");
    photo(&image, [20, 40, 60]);
    let old = source.path().join("original.photojig");
    let new = destination.path().join("copy.photojig");
    project::write(&old, &project()).unwrap();
    let imported = project::import(&old, project(), vec![image.to_string_lossy().into()]).unwrap();
    let asset = &imported.assets[0];
    let preview = project::thumbnail(&old, &asset.path, asset.width, asset.height, false).unwrap();
    project::save_as(&old, &new, &imported).unwrap();
    let cache_dir = destination.path().join("Media/.photojig-previews");
    assert_eq!(fs::read_dir(cache_dir).unwrap().count(), 1);
    assert_eq!(
        project::thumbnail(&new, &asset.path, asset.width, asset.height, false).unwrap(),
        preview
    );
}

#[cfg(unix)]
#[test]
fn preview_cache_rejects_symlinked_directories() {
    let dir = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    photo(&image, [20, 40, 60]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let imported = project::import(&path, project(), vec![image.to_string_lossy().into()]).unwrap();
    std::os::unix::fs::symlink(external.path(), dir.path().join("Media/.photojig-previews"))
        .unwrap();
    let asset = &imported.assets[0];
    assert!(project::thumbnail(&path, &asset.path, asset.width, asset.height, false).is_err());
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
}

#[test]
fn save_as_rejects_conflicting_media_without_overwriting_it() {
    let source = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let red = source.path().join("red.png");
    photo(&red, [255, 0, 0]);
    let old = source.path().join("original.photojig");
    project::write(&old, &project()).unwrap();
    let imported = project::import(&old, project(), vec![red.to_string_lossy().into()]).unwrap();
    fs::create_dir(destination.path().join("Media")).unwrap();
    let conflict = destination.path().join(&imported.assets[0].path);
    fs::write(&conflict, b"unrelated").unwrap();
    let new = destination.path().join("copy.photojig");
    assert!(project::save_as(&old, &new, &imported).is_err());
    assert_eq!(fs::read(conflict).unwrap(), b"unrelated");
    assert!(!new.exists());
}

#[test]
fn export_reports_rendering_and_encoding_and_preserves_output_on_progress_error() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("photo.png");
    photo(&image, [20, 40, 60]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let mut project =
        project::import(&path, project(), vec![image.to_string_lossy().into()]).unwrap();
    project.layouts[0].slots.push(Slot {
        id: "image".into(),
        asset_id: Some(project.assets[0].id.clone()),
        x: 0.0,
        y: 0.0,
        w: 0.5,
        h: 1.0,
        rotation: 0.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    project.layouts[0].slots.push(Slot {
        id: "empty".into(),
        asset_id: None,
        x: 0.5,
        y: 0.0,
        w: 0.5,
        h: 1.0,
        rotation: 0.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    let output = dir.path().join("output.png");
    let mut updates = Vec::new();
    render::export_with_progress(&path, &project, "layout", &output, 200, |event| {
        updates.push(event);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        updates.first(),
        Some(&render::ExportProgress::Rendering {
            completed: 0,
            total: 2000
        })
    );
    assert!(updates.iter().any(|event| matches!(event, render::ExportProgress::Rendering { completed, total: 2000 } if *completed > 0 && *completed < 1000)));
    assert_eq!(
        updates[updates.len() - 2],
        render::ExportProgress::Rendering {
            completed: 2000,
            total: 2000
        }
    );
    assert_eq!(updates.last(), Some(&render::ExportProgress::Encoding));

    project.layouts[0].border_mm = 100.0;
    let mut skipped_updates = Vec::new();
    render::export_with_progress(&path, &project, "layout", &output, 200, |event| {
        skipped_updates.push(event);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        skipped_updates,
        vec![
            render::ExportProgress::Rendering {
                completed: 0,
                total: 2000
            },
            render::ExportProgress::Rendering {
                completed: 1000,
                total: 2000
            },
            render::ExportProgress::Rendering {
                completed: 2000,
                total: 2000
            },
            render::ExportProgress::Encoding,
        ]
    );
    project.layouts[0].slots.clear();
    let mut empty_updates = Vec::new();
    render::export_with_progress(&path, &project, "layout", &output, 200, |event| {
        empty_updates.push(event);
        Ok(())
    })
    .unwrap();
    assert_eq!(empty_updates, vec![render::ExportProgress::Encoding]);

    let previous = fs::read(&output).unwrap();
    let error = render::export_with_progress(&path, &project, "layout", &output, 200, |_| {
        Err("Progress failed".into())
    })
    .unwrap_err();
    assert_eq!(error, "Progress failed");
    assert_eq!(fs::read(output).unwrap(), previous);
}

#[test]
fn export_has_expected_pixels_and_print_density() {
    let dir = tempfile::tempdir().unwrap();
    let red = dir.path().join("red.png");
    photo(&red, [255, 0, 0]);
    let path = dir.path().join("project.photojig");
    project::write(&path, &project()).unwrap();
    let mut project =
        project::import(&path, project(), vec![red.to_string_lossy().into()]).unwrap();
    project.layouts[0].slots.push(Slot {
        id: "slot".into(),
        asset_id: Some(project.assets[0].id.clone()),
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
        rotation: 45.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    let png_path = dir.path().join("output.png");
    render::export(&path, &project, "layout", &png_path, 50).unwrap();
    let decoder = png::Decoder::new(std::io::BufReader::new(fs::File::open(&png_path).unwrap()));
    let reader = decoder.read_info().unwrap();
    assert_eq!((reader.info().width, reader.info().height), (50, 25));
    let density = reader.info().pixel_dims.unwrap();
    assert_eq!((density.xppu, density.yppu), (1969, 1969));
    assert_eq!(
        image::open(&png_path).unwrap().to_rgb8().get_pixel(0, 0).0,
        [255, 0, 0]
    );
    let jpeg_path = dir.path().join("output.jpg");
    render::export(&path, &project, "layout", &jpeg_path, 50).unwrap();
    let jpeg = fs::read(jpeg_path).unwrap();
    assert_eq!(&jpeg[6..11], b"JFIF\0");
    assert_eq!(&jpeg[13..18], &[1, 0, 50, 0, 50]);
    assert_eq!(image::image_dimensions(png_path).unwrap(), (50, 25));
}

#[test]
fn export_rotates_photo_inside_its_slot() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("split.png");
    let mut pixels = RgbImage::new(8, 8);
    for (x, _, pixel) in pixels.enumerate_pixels_mut() {
        *pixel = if x < 4 {
            Rgb([255, 0, 0])
        } else {
            Rgb([0, 0, 255])
        };
    }
    pixels.save(&image).unwrap();
    let path = dir.path().join("project.photojig");
    let mut initial = project();
    initial.layouts[0].height_cm = 2.54;
    project::write(&path, &initial).unwrap();
    let mut project =
        project::import(&path, initial, vec![image.to_string_lossy().into()]).unwrap();
    project.layouts[0].slots.push(Slot {
        id: "slot".into(),
        asset_id: Some(project.assets[0].id.clone()),
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
        rotation: 90.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    let output = dir.path().join("rotated.png");
    render::export(&path, &project, "layout", &output, 50).unwrap();
    let output = image::open(output).unwrap().to_rgb8();
    assert_eq!(output.get_pixel(25, 5).0, [255, 0, 0]);
    assert_eq!(output.get_pixel(25, 45).0, [0, 0, 255]);
}

#[test]
fn export_resolution_is_limited_to_600_dpi() {
    let project = project();
    let layout = &project.layouts[0];
    assert_eq!(render::dimensions(layout, 600).unwrap(), (600, 300));
    assert_eq!(
        render::dimensions(layout, 601).unwrap_err(),
        "DPI must be between 1 and 600"
    );
    assert!(render::dimensions(layout, 0).is_err());
}

#[test]
fn rejects_traversal_and_excessive_export() {
    assert!(!crate::model::valid_media_path("Media/../elsewhere"));
    let mut project = project();
    project.layouts[0].width_cm = 98.0;
    project.layouts[0].height_cm = 75.0;
    assert_eq!(
        render::dimensions(&project.layouts[0], 300).unwrap(),
        (11575, 8858)
    );
    assert!(render::dimensions(&project.layouts[0], 600).is_err());
}

#[test]
#[ignore = "large export resource check"]
fn exports_largest_preset_at_300_dpi() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.photojig");
    let image = dir.path().join("red.png");
    photo(&image, [255, 0, 0]);
    let mut project = project();
    project.layouts[0].width_cm = 98.0;
    project.layouts[0].height_cm = 75.0;
    project::write(&path, &project).unwrap();
    let mut project =
        project::import(&path, project, vec![image.to_string_lossy().into()]).unwrap();
    project.layouts[0].slots.push(Slot {
        id: "slot".into(),
        asset_id: Some(project.assets[0].id.clone()),
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
        rotation: 30.0,
        zoom: 1.0,
        pan_x: 0.0,
        pan_y: 0.0,
        locked: false,
    });
    let output = dir.path().join("large.png");
    render::export(&path, &project, "layout", &output, 300).unwrap();
    assert_eq!(image::image_dimensions(output).unwrap(), (11575, 8858));
}
