<>
  <div style={{ width: 640, height: 400, boxSizing: 'border-box', padding: 32, backgroundColor: '#FFFFFF', display: 'flex', gap: 24, fontFamily: 'sans-serif' }}>
    <img src="__PICTURE__" alt="" width={240} height={336} style={{ objectFit: 'cover', borderRadius: 12, flexShrink: 0 }} />
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
      <div style={{ fontSize: 28, fontWeight: 700, lineHeight: '34px', color: '#111' }}>Field notes,    vol. 3</div>
      <div style={{ fontSize: 15, lineHeight: 1.6, color: '#555', whiteSpace: 'pre-wrap' }}>{'Two spaces  kept,\nand a line break.'}</div>
      <div style={{ fontSize: 13, color: '#888', marginTop: 'auto', display: 'flex', gap: 6 }}>
        <span>12 min</span>
        <span aria-hidden={true}>·</span>
        <span data-kind="tag">Essay</span>
        <span style={{ width: 16, height: 16, borderRadius: 8, backgroundImage: 'url(__PICTURE__)', backgroundSize: 'cover' }} />
        {null}{false}{42}
      </div>
      {/* Keep the rounded outline above the photo's bottom edge. When both images load together,
          Chrome can repaint up to that edge and round the clipped corner pixels differently. */}
      <input type="text" readOnly value="hello@doop.design" style={{ border: 0, outline: '1px solid #DDD', borderRadius: 8, marginBottom: 4, padding: '10px 12px', fontSize: 14, width: 220, zIndex: 1, flex: 1, maxHeight: 40 }} />
    </div>
  </div>
</>
