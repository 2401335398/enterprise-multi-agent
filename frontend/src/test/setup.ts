import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom does not implement layout scrolling.
Element.prototype.scrollIntoView = vi.fn();

// Vitest does not expose global afterEach when `globals` is disabled.
afterEach(cleanup);
