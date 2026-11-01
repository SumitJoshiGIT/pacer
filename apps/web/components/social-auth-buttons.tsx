"use client";

import { useState } from "react";
import { authClient } from "../lib/auth-client";
import { Button } from "./ui/button";
import { GoogleIcon, GithubIcon } from "./provider-icon";

export function SocialAuthButtons() {
  // A second click before the first request's redirect fires would generate
  // a second, different OAuth `state` — overwriting the state cookie the
  // first request just set — and the callback would then fail with a state
  // mismatch depending on which redirect the browser ends up following.
  const [pendingProvider, setPendingProvider] = useState<"google" | "github" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function signInWith(provider: "google" | "github") {
    if (pendingProvider) return;
    setPendingProvider(provider);
    setError(null);
    const failure = `${provider === "google" ? "Google" : "GitHub"} sign-in isn't available right now. Try another sign-in method.`;
    try {
      // Must be absolute: Better Auth resolves/redirects a relative callbackURL
      // against the API's own origin (it's the API that issues the final
      // redirect after the provider round-trip), not wherever the browser
      // happened to be when this was called — a relative "/dashboard" would
      // silently land the user on the API server, not this app.
      const result = await authClient.signIn.social({
        provider,
        callbackURL: `${window.location.origin}/dashboard`,
      });
      // Success leaves the page, so the button stays pending until it does.
      if (result?.error) {
        setError(failure);
        setPendingProvider(null);
      }
    } catch {
      setError(failure);
      setPendingProvider(null);
    }
  }

  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={pendingProvider !== null}
        onClick={() => signInWith("google")}
      >
        <GoogleIcon />
        {pendingProvider === "google" ? "Redirecting..." : "Continue with Google"}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={pendingProvider !== null}
        onClick={() => signInWith("github")}
      >
        <GithubIcon />
        {pendingProvider === "github" ? "Redirecting..." : "Continue with GitHub"}
      </Button>
    </div>
  );
}
