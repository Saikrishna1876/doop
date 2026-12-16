use doopblitz::*;

#[test]
fn canvas_keeps_alpha_across_zoom_and_live_edits() {
    let doc = doopblitz_doc_new(c"<body>".as_ptr(), c"https://doop.design/".as_ptr(), 100, 100, 1.25);
    let (mut w, mut h, mut len) = (0, 0, 0);
    let pixel = |buf: *mut u8, len: usize| {
        let rgba = unsafe { std::slice::from_raw_parts(buf, len) }[..4].to_vec();
        doopblitz_buffer_free(buf, len);
        rgba
    };
    let full = doopblitz_doc_render(doc, &mut w, &mut h, &mut len);
    assert_eq!(pixel(full, len), [255; 4], "exports retain white");
    doopblitz_doc_set_transparent(doc, true);
    let full = doopblitz_doc_render(doc, &mut w, &mut h, &mut len);
    assert_eq!(pixel(full, len), [0; 4]);
    doopblitz_doc_set_html(
        doc,
        c"<body style='margin:0'><div style='height:100px;background:rgba(255,0,0,0.5)'></div>".as_ptr(),
    );
    let tile = doopblitz_doc_render_region(doc, 2.75, 10., 10., 40., 40., &mut w, &mut h, &mut len);
    let rgba = pixel(tile, len);
    doopblitz_doc_free(doc);
    assert_eq!(rgba, [128, 0, 0, 128], "tiles use premultiplied alpha");
}

#[test]
fn contained_image_has_no_white_seam_at_fractional_zoom() {
    use std::io::Cursor;
    use std::time::{Duration, Instant};

    // A dark, wide image in a rounded frame leaves a sliver of uncovered canvas.
    let image = image::RgbaImage::from_pixel(40, 13, image::Rgba([25, 30, 35, 255]));
    let mut png = Cursor::new(Vec::new());
    image.write_to(&mut png, image::ImageFormat::Png).unwrap();
    let data: String = url::form_urlencoded::byte_serialize(png.get_ref()).collect();
    let html = std::ffi::CString::new(format!(
        r#"<body data-doop-canvas-element="true" style="margin:0"><img style="position:absolute;width:100%;height:100%;object-fit:contain" src="data:image/png,{}"></body>"#,
        data.replace('+', "%20")
    )).unwrap();
    let doc = doopblitz_doc_new(html.as_ptr(), c"https://doop.design/".as_ptr(), 101, 34, 1.68);
    doopblitz_doc_set_transparent(doc, true);
    let (mut w, mut h, mut len) = (0, 0, 0);
    let start = Instant::now();
    let buf = loop {
        let buf = doopblitz_doc_render(doc, &mut w, &mut h, &mut len);
        if !doopblitz_doc_loading(doc) {
            break buf;
        }
        doopblitz_buffer_free(buf, len);
        assert!(start.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    };
    let pixels = unsafe { std::slice::from_raw_parts(buf, len) };
    let center = (h / 2 * w + w / 2) as usize * 4;
    assert_eq!(&pixels[center..center + 4], &[25, 30, 35, 255]);
    assert!(pixels.chunks_exact(4).any(|p| p[3] < 255));
    assert!(pixels.chunks_exact(4).all(|p| p[0] <= 26 && p[1] <= 31 && p[2] <= 36));
    doopblitz_buffer_free(buf, len);
    doopblitz_doc_free(doc);
}
