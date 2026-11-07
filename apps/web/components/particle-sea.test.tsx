import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { buildParticles, ParticleSea } from "./particle-sea";

describe("buildParticles", () => {
  it("lays out u, v and seed triples within the requested count, far rows first", () => {
    const particles = buildParticles(1000, 1.6);

    expect(particles.length % 3).toBe(0);
    expect(particles.length / 3).toBeLessThanOrEqual(1000);
    expect(particles.length / 3).toBeGreaterThan(900);
    expect(particles[1]).toBe(1);
    expect(particles[particles.length - 2]).toBe(0);
  });
});

describe("ParticleSea", () => {
  it("stays hidden from assistive tech and leaves the hero background alone without WebGL", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const { container } = render(<ParticleSea className="absolute" />);

    const canvas = container.querySelector("canvas");
    expect(canvas).toHaveAttribute("aria-hidden", "true");
    expect(canvas).toHaveClass("opacity-0", "absolute");
    vi.restoreAllMocks();
  });
});
