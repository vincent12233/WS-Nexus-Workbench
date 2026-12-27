// Keep the three polygons readable by scripts/render-windows-icon.ps1.
export function BrandMark({size}) {
  return <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
    <path fill="#61e6c1" d="M22 28 22 4H29L29 28Z"/>
    <path fill="white" d="M22 28 3 4H10L29 28Z"/>
    <path fill="white" d="M3 28 3 4H10L10 28Z"/>
  </svg>
}
