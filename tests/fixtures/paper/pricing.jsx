export default function Pricing() {
  return (
    <div style={{ width: 390, height: 844, boxSizing: 'border-box', background: '#0B1020', padding: 24, display: 'grid', gridTemplateRows: 'auto 1fr auto', rowGap: 20, fontFamily: 'monospace', color: '#E6E9F5' }}>
      {/* header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontSize: 24, fontWeight: 700 }}>Plans</span>
        <span style={{ fontSize: 12, opacity: 0.6 }}>billed yearly</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ border: '1px solid #2A3154', borderRadius: 16, padding: 20, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 14, opacity: 0.7 }}>Free</div>
          <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1 }}>$0</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
            <li>3 canvases</li>
            <li>5 MB uploads</li>
          </ul>
        </div>
        <div style={{ border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-card)', padding: 20, display: 'flex', flexDirection: 'column', gap: 8, backgroundImage: 'radial-gradient(120% 80% at 100% 0%, rgba(124, 140, 255, 0.35), transparent)' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ fontSize: 14, opacity: 0.7 }}>Pro</div>
            <div style={{ fontSize: 10, padding: '2px 8px', borderRadius: 999, background: '#7C8CFF', color: '#0B1020', fontWeight: 700 }}>POPULAR</div>
          </div>
          <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1 }}>
            $12<span style={{ fontSize: 14, fontWeight: 400, opacity: 0.6 }}> /seat</span>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
            <li>Unlimited canvases</li>
            <li>100 MB uploads</li>
            <li>Shared libraries &mdash; fonts &amp; components</li>
          </ul>
          <svg width="302" height="48" viewBox="0 0 302 48" style={{ marginTop: 8 }}>
            <defs>
              <linearGradient id="spark" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
                <stop offset="0" stopColor="#7C8CFF" stopOpacity="0.2" />
                <stop offset="1" stopColor="#7C8CFF" />
              </linearGradient>
            </defs>
            <polyline points="0,40 40,34 80,36 120,22 160,26 200,12 240,16 302,4" fill="none" stroke="url(#spark)" strokeWidth={3} strokeLinecap="round" strokeDasharray="1 0" />
            <text x="0" y="12" fontSize="10" fill="#E6E9F5" fillOpacity={0.5} textAnchor="start">usage</text>
          </svg>
        </div>
      </div>
      <button type="button" disabled={false} tabIndex={0} style={{ all: 'unset', textAlign: 'center', padding: '16px 0', borderRadius: 14, background: '#E6E9F5', color: '#0B1020', fontSize: 15, fontWeight: 700, WebkitFontSmoothing: 'antialiased', '--ring': '#7C8CFF', boxShadow: '0 0 0 3px var(--ring)' }} onClick={() => { track('upgrade') }}>
        Upgrade
      </button>
    </div>
  );
}
