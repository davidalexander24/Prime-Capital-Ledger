import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { StockLogo } from "@/components/ui/stock-logo";

const logo = (ticker: string) => renderToStaticMarkup(createElement(StockLogo, { ticker })).match(/src="([^"]*)"/)?.[1];

// ANTM is Antam in Jakarta and used to be Anthem in New York.
test("an Indonesian share never asks for the logo of the US ticker with the same letters", () => {
  expect(logo("ANTM.JK")).toMatch(/\/ANTM\.JK\.png$/);
  expect(logo("ANTM")).toMatch(/\/ANTM\.png$/);
});

// Its files are named after companies, so v--big.svg is not Visa.
test("no logo comes from TradingView by ticker", () => {
  expect(logo("V")).not.toContain("tradingview");
});
