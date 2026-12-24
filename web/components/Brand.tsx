export function Brand({ compact = false, department = "Operations" }: { compact?: boolean; department?: string }) {
  return <div className={`brand ${compact ? 'brand-compact' : ''}`}>
    <span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none"><path transform="translate(6 -3.5) scale(.088 .127)" d="M5 285C90 200 230 165 390 171Q414 177 395 190C330 225 275 262 228 300C330 250 450 215 585 283Q594 292 580 291C450 232 330 262 132 372Q92 388 101 360C150 290 220 230 315 188C210 190 110 225 25 290Q3 298 5 285Z" fill="currentColor" stroke="currentColor" strokeWidth="14" strokeLinejoin="round" /></svg></span>
    <div><strong>Power Zone</strong><span>{department}</span></div>
  </div>;
}
