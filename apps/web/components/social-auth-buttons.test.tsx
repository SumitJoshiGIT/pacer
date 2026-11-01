import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { signInSocial } = vi.hoisted(() => ({ signInSocial: vi.fn() }));
vi.mock("../lib/auth-client", () => ({
  authClient: { signIn: { social: signInSocial } },
}));

import { SocialAuthButtons } from "./social-auth-buttons";

describe("SocialAuthButtons", () => {
  beforeEach(() => {
    signInSocial.mockReset();
  });

  it("signs in with google, using an absolute callback URL", async () => {
    const user = userEvent.setup();
    render(<SocialAuthButtons />);

    await user.click(screen.getByRole("button", { name: /continue with google/i }));

    expect(signInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: `${window.location.origin}/dashboard`,
    });
  });

  it("signs in with github, using an absolute callback URL", async () => {
    const user = userEvent.setup();
    render(<SocialAuthButtons />);

    await user.click(screen.getByRole("button", { name: /continue with github/i }));

    expect(signInSocial).toHaveBeenCalledWith({
      provider: "github",
      callbackURL: `${window.location.origin}/dashboard`,
    });
  });

  it("shows the failure and re-enables the buttons when sign-in returns an error", async () => {
    signInSocial.mockResolvedValue({ error: { status: 500 } });
    const user = userEvent.setup();
    render(<SocialAuthButtons />);

    await user.click(screen.getByRole("button", { name: /continue with google/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Google sign-in isn't available");
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeEnabled();
  });

  it("recovers the same way when the request itself fails", async () => {
    signInSocial.mockRejectedValue(new Error("network"));
    const user = userEvent.setup();
    render(<SocialAuthButtons />);

    await user.click(screen.getByRole("button", { name: /continue with github/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("GitHub sign-in isn't available");
    expect(screen.getByRole("button", { name: /continue with github/i })).toBeEnabled();
  });
});
