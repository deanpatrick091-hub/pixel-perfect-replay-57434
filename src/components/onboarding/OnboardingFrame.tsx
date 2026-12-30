import type { ReactNode } from "react";
import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { Link } from "@tanstack/react-router";
import "./onboarding.css";

/** The terminal keeps its established visual tokens. Only public onboarding uses this presentation. */
export function OnboardingFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="bf-onboarding">
      <div className="bf-onboarding-wrap">
        <div className="bf-onboarding-top">
          <Link to="/" className="bf-onboarding-back"><ArrowLeft size={16} aria-hidden="true" /> Back to Bondfire</Link>
          <span className="bf-onboarding-caption">SOLANA PAPER TRADING</span>
        </div>
        <div className={wide ? "bf-onboarding-wide" : "bf-onboarding-split"}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Monochrome rendering of the existing Bondfire B mark, preserving its shape. */
export function OnboardingBrand() {
  return (
    <div className="bf-onboarding-brand" aria-hidden="true">
      <svg viewBox="0 0 64 64" width="46" height="46">
        <path d="M20 15h13c8 0 13 4.5 13 10.5 0 4.2-2.3 6.4-5.3 7.6C45 34.3 47 37.1 47 41c0 6.2-5.3 10-13 10H20V15zm8 7v8h5c3 0 4.8-1.4 4.8-4.2 0-2.4-1.8-3.8-4.8-3.8h-5zm0 15v7h6c3.2 0 4.9-1.2 4.9-3.5S37 37 34 37z" fill="currentColor" />
      </svg>
      <span>bondfire</span>
    </div>
  );
}

/** Existing verified public information; separate legal policies await review. */
export function OnboardingPolicies({ registration = false }: { registration?: boolean }) {
  return (
    <div className="bf-onboarding-policies">
      {registration ? <p>Learn about Bondfire before creating an account.</p> : null}
      <nav aria-label={registration ? "Account information" : "Membership information"}>
        <Link to="/about">About and trading risks</Link>
        <Link to="/faq">Account FAQ</Link>
        <a href="mailto:mixllzwos@gmail.com">Billing, refunds and support</a>
      </nav>
    </div>
  );
}

export function OnboardingPassField({ id, label, value, onChange, show, setShow, autoComplete, disabled = false }: {
  id: string; label: string; value: string; onChange: (value: string) => void; show: boolean;
  setShow: (show: boolean) => void; autoComplete: "current-password" | "new-password"; disabled?: boolean;
}) {
  return (
    <div className="bf-onboarding-field">
      <label htmlFor={id}>{label}</label>
      <div className="bf-onboarding-password">
        <input id={id} type={show ? "text" : "password"} required minLength={6} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} disabled={disabled} />
        <button type="button" className="bf-onboarding-eye" aria-label={show ? "Hide password" : "Show password"} aria-controls={id} onClick={() => setShow(!show)} disabled={disabled}>
          {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
