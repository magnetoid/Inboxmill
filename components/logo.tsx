/** The Inboxmill symbol: an envelope that is also an M. Decoration only, so always next to the name. */
export function LogoMark({ width = 30, className }: { width?: number; className?: string }) {
  return (
    <svg width={width} height={Math.round((width * 281) / 382)} viewBox="140 183 382 281" fill="#02f79d" aria-hidden="true" className={className}>
      <path d="M180 183H221Q231 183 239 189L331 252L423 189Q431 183 441 183H482Q514 183 522 221L331 354L140 221Q148 183 180 183Z" />
      <path d="M140 240L331 380L522 240V424Q522 464 482 464H404V374L331 434L259 374V464H180Q140 464 140 424Z" />
    </svg>
  );
}
