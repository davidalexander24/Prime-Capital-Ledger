"use client";

import { useCallback, useState } from "react";

interface StockLogoProps {
  ticker: string;
  className?: string;
  size?: number;
}

function StockLogoInner({
  ticker,
  className = "",
  size = 32,
}: StockLogoProps) {
  const [errorCount, setErrorCount] = useState(0);

  // A server-rendered <img> can fail before hydration attaches onError, which
  // left a broken image instead of moving to the next source.
  const imgRef = useCallback((img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth === 0) {
      setErrorCount((prev) => prev + 1);
    }
  }, []);

  // The whole ticker, because its letters alone are not unique: ANTM is Anthem in
  // New York and ANTM.JK is Antam in Jakarta. TradingView is no source here. It
  // names its files after companies, so meta and v are other firms.
  const symbol = ticker.toUpperCase();
  const isIdx = symbol.endsWith(".JK");
  const cleanTicker = symbol.replace(".JK", "");

  const sources = [
    `https://financialmodelingprep.com/image-stock/${symbol}.png`,
    `https://eodhd.com/img/logos/${isIdx ? "JK" : "US"}/${cleanTicker}.png`,
  ];

  const imgSrc = sources[errorCount];

  if (errorCount >= sources.length) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg border border-line-soft bg-transparent text-fg-4 font-semibold tracking-wide ${className}`}
        style={{ width: size, height: size, fontSize: size * 0.4 }}
      >
        {cleanTicker.slice(0, 2)}
      </div>
    );
  }

  return (
    <div 
      className={`relative shrink-0 flex items-center justify-center bg-transparent ${className}`} 
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={imgSrc}
        alt={`${cleanTicker} logo`}
        width={size}
        height={size}
        className="h-full w-full object-contain opacity-85 mix-blend-multiply dark:mix-blend-normal transition-opacity duration-300 hover:opacity-100"
        onError={() => {
          setErrorCount((prev) => prev + 1);
        }}
      />
    </div>
  );
}

export function StockLogo(props: StockLogoProps) {
  return <StockLogoInner key={props.ticker} {...props} />;
}