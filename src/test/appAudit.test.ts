/**
 * Fixes from the 79-check app audit (APP-AUDIT-RESULTS.md) that are about configuration and
 * small helpers: nothing is loaded from or sent to Google, the window's Content Security Policy
 * allows only what the app uses, and remote plain-http AI addresses are recognised.
 */
/// <reference types="node" />
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderHook, act } from "@testing-library/react";
import { isPlainHttpRemote } from "../lib/urls";
import { useShowMore } from "../hooks/useShowMore";
import indexHtml from "../../index.html?raw";
import buildWorkflow from "../../.github/workflows/build.yml?raw";
import tauriConf from "../../src-tauri/tauri.conf.json";

// CSS is blanked in tests (vitest css: false), so the stylesheet is read from disk.
const indexCss = readFileSync("src/index.css", "utf8");   // vitest runs from the repo root
// Every app source file (not tests), as text.
const sources = import.meta.glob(["../**/*.{ts,tsx,css}", "!../**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const fonts = import.meta.glob("../assets/fonts/*.woff2", { query: "?url", import: "default", eager: true });
describe("nothing goes to Google (user, 2026-11-30)", () => {
  it("the app's page loads no Google font", () => {
    expect(indexHtml).not.toMatch(/googleapis|gstatic/);
  });

  it("no source file talks to Google Analytics or Google Fonts", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);   // control: the files were read
    const offenders = Object.entries(sources)
      .filter(([, text]) => /google-analytics|googletagmanager|fonts\.googleapis|fonts\.gstatic|VITE_GA_/.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it("the font ships inside the app", () => {
    expect(indexCss).toMatch(/@font-face[\s\S]*font-family: "Nunito Sans"[\s\S]*url\("\.\/assets\/fonts\/NunitoSans-Variable\.woff2"\)/);
    expect(Object.keys(fonts)).toEqual(["../assets/fonts/NunitoSans-Variable.woff2"]);
  });

  it("the release build no longer passes a Google Analytics id", () => {
    expect(buildWorkflow).not.toContain("VITE_GA_MEASUREMENT_ID");
  });
});

describe("the window's Content Security Policy", () => {
  const csp: string = tauriConf.app.security.csp;
  const directive = (name: string) => (csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(name + " ")) || "");

  it("connects only to the app's own backend port (and crash reports)", () => {
    const connect = directive("connect-src");
    expect(connect).toContain("http://127.0.0.1:8743");
    expect(connect).not.toMatch(/:\*/);
    expect(connect).not.toMatch(/localhost:\*|google/);
  });

  it("loads images only from the app itself", () => {
    expect(directive("img-src").split(/\s+/).slice(1).sort()).toEqual(["'self'", "blob:", "data:"]);
  });

  it("allows no Google hosts at all", () => {
    expect(csp).not.toMatch(/google|gstatic/);
  });
});

describe("isPlainHttpRemote", () => {
  it.each([
    ["http://192.168.1.20:11434", true],
    ["http://my-server.lan/v1", true],
    ["http://localhost:11434", false],
    ["http://127.0.0.1:1234/v1", false],
    ["http://[::1]:8080", false],
    ["https://api.together.xyz/v1", false],
    ["", false],
    ["not a url", false],
  ])("%s -> %s", (address, expected) => {
    expect(isPlainHttpRemote(address)).toBe(expected);
  });
});

describe("useShowMore", () => {
  it("shows 50 at first and 50 more each time", () => {
    const items = Array.from({ length: 120 }, (_, i) => i);
    const { result } = renderHook(() => useShowMore(items));
    expect(result.current.visible).toHaveLength(50);
    expect(result.current.hidden).toBe(70);
    act(() => result.current.showMore());
    expect(result.current.visible).toHaveLength(100);
    act(() => result.current.showMore());
    expect(result.current.visible).toHaveLength(120);
    expect(result.current.hidden).toBe(0);
  });
});
