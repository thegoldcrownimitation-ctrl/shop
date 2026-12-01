import logo from "@/assets/logo.png";
import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Crown, Lock, Mail, AlertCircle, ShieldCheck, CheckCircle, ArrowLeft } from "lucide-react";
import { useCustomer } from "@/components/storefront/customer-context";
import { Button } from "@/components/ui/button";
import { pageHead } from "@/utils/page-head";
import { describeAuthError } from "@/services/shopify-customer-account";

export const Route = createFileRoute("/login")({
  component: LoginPage,
  head: () =>
    pageHead(
      "Sign In | The Gold Crown",
      "Sign in to your customer account at The Gold Crown to access your orders and saved addresses.",
      "/login",
      { noindex: true },
    ),
});

export function LoginPage() {
  const {
    customer,
    loginWithShopify,
    login,
    recoverPassword,
    isCustomerAccountApiConfigured,
    loading,
  } = useCustomer();
  const navigate = useNavigate();

  // If already authenticated, redirect to /account (in an effect — never navigate during render)
  useEffect(() => {
    if (!loading && customer) {
      navigate({ to: "/account" });
    }
  }, [loading, customer, navigate]);

  // Read params if returned by OAuth or if navigated with ?mode=recover
  const searchParams = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : "",
  );
  const oauthError = searchParams.get("error");
  const initialMode = searchParams.get("mode") === "recover" ? "recover" : "login";

  const [mode, setMode] = useState<"login" | "recover">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [recoverEmail, setRecoverEmail] = useState("");
  const [recoverSent, setRecoverSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleLegacyLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await login(email, password);
      navigate({ to: "/account" });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Invalid credentials.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await recoverPassword(recoverEmail);
      setRecoverSent(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Password recovery request failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="account-container page-width">
      <div className="auth-card" style={{ maxWidth: 460, margin: "2rem auto" }}>
        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: "1.75rem" }}>
          <img
            src={logo}
            alt="The Gold Crown"
            style={{
              height: "68px",
              width: "auto",
              margin: "0 auto 1rem auto",
              display: "block",
              objectFit: "contain",
            }}
          />
          <h1 style={{ fontSize: "1.75rem", fontWeight: 700, margin: "0 0 0.5rem" }}>
            {mode === "login" ? "Sign In" : "Reset Your Password"}
          </h1>
          {mode === "recover" && (
            <p style={{ color: "var(--muted-foreground)", fontSize: "0.95rem", margin: 0 }}>
              Enter your registered email address and Shopify will send you a password recovery
              link.
            </p>
          )}
        </div>

        {oauthError && (
          <div
            style={{
              padding: "0.85rem 1rem",
              borderRadius: 8,
              background: "color-mix(in oklab, var(--destructive) 10%, transparent)",
              border: "1px solid color-mix(in oklab, var(--destructive) 30%, transparent)",
              color: "var(--destructive)",
              fontSize: "0.9rem",
              marginBottom: "1.25rem",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <AlertCircle size={18} />
            <span>{describeAuthError(oauthError)}</span>
          </div>
        )}

        {/* ── MODE: FORGOT PASSWORD ── */}
        {mode === "recover" ? (
          <div>
            {recoverSent ? (
              <div
                style={{
                  padding: "1.25rem",
                  borderRadius: 8,
                  background: "color-mix(in oklab, var(--primary) 10%, transparent)",
                  border: "1px solid color-mix(in oklab, var(--primary) 30%, transparent)",
                  color: "var(--foreground)",
                  fontSize: "0.95rem",
                  marginBottom: "1.5rem",
                  textAlign: "center",
                }}
              >
                <CheckCircle size={32} className="text-primary mx-auto mb-2" />
                <div style={{ fontWeight: 600, marginBottom: "0.35rem" }}>
                  Password Reset Email Sent
                </div>
                <p style={{ fontSize: "0.85rem", color: "var(--muted-foreground)", margin: 0 }}>
                  If an account exists for <strong>{recoverEmail}</strong>, you will receive an
                  official Shopify password reset link in your inbox shortly.
                </p>
              </div>
            ) : (
              <form
                onSubmit={handleRecover}
                style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
              >
                {formError && (
                  <div
                    style={{
                      padding: "0.75rem",
                      borderRadius: 6,
                      background: "color-mix(in oklab, var(--destructive) 10%, transparent)",
                      color: "var(--destructive)",
                      fontSize: "0.85rem",
                    }}
                  >
                    {formError}
                  </div>
                )}

                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: "0.85rem",
                      fontWeight: 600,
                      marginBottom: "0.35rem",
                    }}
                  >
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={recoverEmail}
                    onChange={(e) => setRecoverEmail(e.target.value)}
                    placeholder="your@email.com"
                    className="field"
                    style={{ width: "100%" }}
                  />
                </div>

                <Button type="submit" disabled={submitting} className="w-full" size="lg">
                  {submitting ? "Sending Reset Link..." : "Send Reset Link"}
                </Button>
              </form>
            )}

            <div style={{ marginTop: "1.25rem", textAlign: "center" }}>
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setRecoverSent(false);
                  setFormError(null);
                }}
                className="text-link text-sm"
                style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}
              >
                <ArrowLeft size={14} /> Back to Sign In
              </button>
            </div>
          </div>
        ) : (
          /* ── MODE: LOGIN ── */
          <div>
            <form
              onSubmit={handleLegacyLogin}
              style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
            >
              {formError && (
                <div
                  style={{
                    padding: "0.75rem",
                    borderRadius: 6,
                    background: "color-mix(in oklab, var(--destructive) 10%, transparent)",
                    color: "var(--destructive)",
                    fontSize: "0.85rem",
                  }}
                >
                  {formError}
                </div>
              )}

              <div>
                <label
                  style={{
                    display: "block",
                    fontSize: "0.85rem",
                    fontWeight: 600,
                    marginBottom: "0.35rem",
                  }}
                >
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="your@email.com"
                  className="field"
                  style={{ width: "100%" }}
                />
              </div>

              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "0.35rem",
                  }}
                >
                  <label style={{ fontSize: "0.85rem", fontWeight: 600, margin: 0 }}>
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("recover");
                      setRecoverEmail(email);
                      setRecoverSent(false);
                      setFormError(null);
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "var(--primary)",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      cursor: "pointer",
                      textDecoration: "underline",
                      padding: 0,
                    }}
                  >
                    Forgot password?
                  </button>
                </div>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="field"
                  style={{ width: "100%" }}
                />
              </div>

              <Button type="submit" disabled={submitting} className="w-full" size="lg">
                {submitting ? "Signing in..." : "Sign In"}
              </Button>

              <div style={{ textAlign: "center", marginTop: "0.5rem" }}>
                <button
                  type="button"
                  onClick={() => {
                    setMode("recover");
                    setRecoverEmail(email);
                    setRecoverSent(false);
                    setFormError(null);
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--primary)",
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    cursor: "pointer",
                    textDecoration: "underline",
                    padding: "4px",
                  }}
                >
                  Forgot your password? Click here to reset
                </button>
              </div>
            </form>

            <div
              style={{
                marginTop: "1.75rem",
                paddingTop: "1.25rem",
                borderTop: "1px solid var(--border)",
                textAlign: "center",
                fontSize: "0.9rem",
                color: "var(--muted-foreground)",
              }}
            >
              New to The Gold Crown?{" "}
              <Link
                to="/register"
                style={{
                  color: "var(--primary)",
                  fontWeight: 600,
                  textDecoration: "underline",
                }}
              >
                Create an Account
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
