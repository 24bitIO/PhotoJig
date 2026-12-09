use crate::{
    model::{Layout, Project, Slot},
    project, render,
};
use image::{Rgb, RgbImage};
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
    let preview = project::thumbnail(&path, &asset.path, asset.width, asset.height).unwrap();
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
fn rejects_traversal_and_excessive_export() {
    assert!(!crate::model::valid_media_path("Media/../elsewhere"));
    let mut project = project();
    project.layouts[0].width_cm = 98.0;
    project.layouts[0].height_cm = 75.0;
    assert_eq!(
        render::dimensions(&project.layouts[0], 300).unwrap(),
        (11575, 8858)
    );
    assert!(render::dimensions(&project.layouts[0], 1200).is_err());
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
