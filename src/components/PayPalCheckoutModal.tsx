import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Check, 
  Shield, 
  Lock, 
  ExternalLink, 
  Loader2, 
  CheckCircle2, 
  AlertCircle, 
  ArrowRight,
  CreditCard,
  Building2,
  Mail,
  User,
  Globe2
} from 'lucide-react';
import { PlanTier } from '../types';
import { PLAN_DEFINITIONS } from '../utils/quotaManager';

declare global {
  interface Window {
    paypal?: {
      Buttons: (config: {
        style?: Record<string, unknown>;
        createOrder: () => Promise<string>;
        onApprove: (data: { orderID: string; payerID?: string }) => Promise<void>;
        onCancel?: () => void;
        onError?: (err: unknown) => void;
      }) => {
        isEligible?: () => boolean;
        render: (container: HTMLElement | string) => Promise<void>;
        close?: () => Promise<void>;
      };
    };
  }
}

interface PayPalCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  tier: PlanTier;
  billingCycle: 'monthly' | 'annual';
  onSuccessfulPayment: (data: {
    tier: PlanTier;
    orderId: string;
    payerId?: string;
    licenseKey: string;
    email: string;
    billingCycle: 'monthly' | 'annual';
  }) => void;
}

function isTrustedPayPalApprovalUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (
      parsed.hostname === 'www.paypal.com' ||
      parsed.hostname === 'paypal.com' ||
      parsed.hostname === 'www.sandbox.paypal.com'
    );
  } catch {
    return false;
  }
}

export const PayPalCheckoutModal: React.FC<PayPalCheckoutModalProps> = ({
  isOpen,
  onClose,
  tier,
  billingCycle,
  onSuccessfulPayment
}) => {
  const [email, setEmail] = useState('engineer@robotics-lab.ai');
  const [name, setName] = useState('Senior Robotics Engineer');
  const [organization, setOrganization] = useState('Autonomous Systems Lab');
  const [currency, setCurrency] = useState('GBP');
  const [paymentMethod, setPaymentMethod] = useState<'paypal' | 'card' | 'paylater'>('paypal');
  
  const [isLoading, setIsLoading] = useState(false);
  const [isSdkLoading, setIsSdkLoading] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [pendingApprovalUrl, setPendingApprovalUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successData, setSuccessData] = useState<{
    orderId: string;
    payerId: string;
    licenseKey: string;
    tier: PlanTier;
    amount: number;
    email: string;
  } | null>(null);

  const [paypalConfig, setPaypalConfig] = useState<{
    configured: boolean;
    clientId: string | null;
    fullClientId: string | null;
    mode: string;
    isLive?: boolean;
  } | null>(null);

  const paypalButtonsContainerRef = useRef<HTMLDivElement | null>(null);
  const latestFormRef = useRef({
    email,
    name,
    organization,
    currency,
    tier,
    billingCycle,
    onSuccessfulPayment
  });
  latestFormRef.current = {
    email,
    name,
    organization,
    currency,
    tier,
    billingCycle,
    onSuccessfulPayment
  };

  const planDef = PLAN_DEFINITIONS[tier] || PLAN_DEFINITIONS.pro;

  const prices: Record<PlanTier, { monthly: number; annual: number }> = {
    developer: { monthly: 0, annual: 0 },
    pro: { monthly: 499, annual: 399 * 12 },
    team: { monthly: 1499, annual: 1199 * 12 },
    enterprise: { monthly: 4999, annual: 3999 * 12 }
  };

  const currentPrice = billingCycle === 'annual' ? prices[tier].annual : prices[tier].monthly;
  const monthlyEquivalent = billingCycle === 'annual' ? Math.round(prices[tier].annual / 12) : prices[tier].monthly;
  const isLiveMode = paypalConfig?.mode === 'live';
  const isLiveUnconfigured = paypalConfig?.mode === 'live_unconfigured';

  useEffect(() => {
    if (!isOpen) {
      setSuccessData(null);
      setError(null);
      setIsLoading(false);
      setIsSdkLoading(false);
      setSdkReady(false);
      setSdkFailed(false);
      setPendingApprovalUrl(null);
      return;
    }

    fetch('/api/paypal/config')
      .then(async res => {
        const text = await res.text();
        return text ? JSON.parse(text) : {};
      })
      .then(data => setPaypalConfig(data))
      .catch(() => setPaypalConfig({ configured: false, clientId: null, fullClientId: null, mode: 'sandbox' }));
  }, [isOpen]);

  // Dynamically load & render official PayPal Smart Buttons when running in Live mode
  useEffect(() => {
    if (!isOpen || successData || !isLiveMode || !paypalConfig?.fullClientId) {
      return;
    }

    let cancelled = false;
    let buttonsInstance: { close?: () => Promise<void> } | null = null;
    const container = paypalButtonsContainerRef.current;

    const renderButtons = async () => {
      if (cancelled || !window.paypal || !paypalButtonsContainerRef.current) return;

      paypalButtonsContainerRef.current.innerHTML = '';
      try {
        const instance = window.paypal.Buttons({
          style: {
            layout: 'vertical',
            color: 'gold',
            shape: 'rect',
            label: 'paypal',
            height: 44
          },
          createOrder: async () => {
            setError(null);
            setPendingApprovalUrl(null);
            const f = latestFormRef.current;
            const res = await fetch('/api/paypal/create-order', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                tier: f.tier,
                billingCycle: f.billingCycle,
                currency: f.currency,
                email: f.email,
                payerName: f.name,
                organization: f.organization
              })
            });
            const data = await res.json();
            if (!res.ok || !data.orderId) {
              const msg = data.details ? `${data.error} (${data.details})` : (data.error || 'Failed to initialize live PayPal order');
              setError(msg);
              throw new Error(msg);
            }
            return data.orderId;
          },
          onApprove: async (data) => {
            setIsLoading(true);
            setError(null);
            const f = latestFormRef.current;
            try {
              const captureRes = await fetch('/api/paypal/capture-order', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  orderId: data.orderID,
                  tier: f.tier,
                  email: f.email,
                  billingCycle: f.billingCycle
                })
              });
              const captureData = await captureRes.json();
              if (!captureRes.ok || !captureData.success) {
                const msg = captureData.details
                  ? `${captureData.error} (${captureData.details})`
                  : (captureData.error || 'Failed to capture live PayPal payment');
                throw new Error(msg);
              }

              const activePrice = f.billingCycle === 'annual' ? prices[f.tier].annual : prices[f.tier].monthly;
              const completed = {
                orderId: captureData.orderId || data.orderID,
                payerId: captureData.payerId || data.payerID || 'PAYER_LIVE',
                licenseKey: captureData.licenseKey,
                tier: (captureData.tier || f.tier) as PlanTier,
                amount: activePrice,
                email: captureData.payerEmail || f.email
              };

              setSuccessData(completed);
              f.onSuccessfulPayment({
                tier: completed.tier,
                orderId: completed.orderId,
                payerId: completed.payerId,
                licenseKey: completed.licenseKey,
                email: completed.email,
                billingCycle: f.billingCycle
              });
            } catch (err: any) {
              setError(err.message || 'Live payment capture failed.');
            } finally {
              setIsLoading(false);
            }
          },
          onCancel: () => {
            setError('PayPal checkout was cancelled before approval.');
          },
          onError: (err: unknown) => {
            console.warn('PayPal Live SDK error:', err);
            setError((prev) => prev || 'PayPal window encountered an issue inside this frame. Use the Hosted PayPal Checkout button below.');
          }
        });

        buttonsInstance = instance;
        await instance.render(paypalButtonsContainerRef.current);
        if (!cancelled) {
          setSdkReady(true);
          setSdkFailed(false);
          setIsSdkLoading(false);
        }
      } catch (err: any) {
        if (!cancelled) {
          setIsSdkLoading(false);
          setSdkReady(false);
          setSdkFailed(true);
          setError(err?.message || null);
        }
      }
    };

    const trimmedClientId = paypalConfig.fullClientId.trim();
    const existingScript = document.getElementById('paypal-live-sdk-script') as HTMLScriptElement | null;
    const expectedSrc = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(trimmedClientId)}&currency=${encodeURIComponent(currency)}&intent=capture&components=buttons`;

    if (existingScript && existingScript.src === expectedSrc && window.paypal) {
      setIsSdkLoading(true);
      setSdkFailed(false);
      renderButtons();
    } else {
      if (existingScript) {
        existingScript.remove();
        delete window.paypal;
      }
      setIsSdkLoading(true);
      setSdkReady(false);
      setSdkFailed(false);
      const script = document.createElement('script');
      script.id = 'paypal-live-sdk-script';
      script.src = expectedSrc;
      script.async = true;
      script.onload = () => {
        renderButtons();
      };
      script.onerror = () => {
        if (!cancelled) {
          setIsSdkLoading(false);
          setSdkReady(false);
          setSdkFailed(true);
        }
      };
      document.body.appendChild(script);
    }

    return () => {
      cancelled = true;
      if (buttonsInstance?.close) {
        buttonsInstance.close().catch(() => {});
      }
      if (container) {
        container.innerHTML = '';
      }
    };
  }, [isOpen, isLiveMode, paypalConfig?.fullClientId, currency, successData]);

  if (!isOpen) return null;

  // Hosted redirect fallback for Live mode inside iframes / popup-restricted browsers
  const handleCreateLiveHostedOrder = async () => {
    setIsLoading(true);
    setError(null);
    setPendingApprovalUrl(null);
    try {
      const res = await fetch('/api/paypal/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tier,
          billingCycle,
          currency,
          email,
          payerName: name,
          organization
        })
      });
      const data = await res.json();
      if (!res.ok || !data.orderId) {
        throw new Error(data.details ? `${data.error} (${data.details})` : (data.error || 'Failed to create Live PayPal order'));
      }
      if (!isTrustedPayPalApprovalUrl(data.approvalUrl)) {
        throw new Error('PayPal did not return a valid approval URL.');
      }
      setPendingApprovalUrl(data.approvalUrl);
    } catch (err: any) {
      setError(err.message || 'Could not initialize Hosted PayPal Checkout.');
    } finally {
      setIsLoading(false);
    }
  };

  // Sandbox / Demo One-Click Flow
  const handleExecuteSandboxPayment = async (selectedMethod: 'paypal' | 'card' | 'paylater') => {
    setIsLoading(true);
    setError(null);

    try {
      const createRes = await fetch('/api/paypal/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tier,
          billingCycle,
          currency,
          email,
          payerName: name,
          organization
        })
      });

      const orderData = await createRes.json();
      if (!createRes.ok || !orderData.orderId) {
        throw new Error(orderData.details ? `${orderData.error} (${orderData.details})` : (orderData.error || 'Failed to initialize PayPal order'));
      }

      const orderId = orderData.orderId;

      const captureRes = await fetch('/api/paypal/capture-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId,
          tier,
          email,
          billingCycle
        })
      });

      const captureData = await captureRes.json();
      if (!captureRes.ok || !captureData.success) {
        throw new Error(captureData.details ? `${captureData.error} (${captureData.details})` : (captureData.error || 'Failed to capture PayPal payment'));
      }

      const completed = {
        orderId: captureData.orderId || orderId,
        payerId: captureData.payerId || `PP-PAYER-${Date.now().toString(36).toUpperCase()}`,
        licenseKey: captureData.licenseKey || `PAYPAL-AIGEN-${tier.toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
        tier,
        amount: currentPrice,
        email
      };

      setSuccessData(completed);

      onSuccessfulPayment({
        tier,
        orderId: completed.orderId,
        payerId: completed.payerId,
        licenseKey: completed.licenseKey,
        email,
        billingCycle
      });
    } catch (err: any) {
      console.error('PayPal checkout error:', err);
      setError(err.message || 'An unexpected error occurred during PayPal checkout.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div id="paypal-checkout-overlay" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6 my-8 font-mono text-slate-200">
        
        {/* Close Button */}
        <button
          id="close-paypal-checkout"
          onClick={onClose}
          className="absolute top-5 right-5 p-2 text-slate-400 hover:text-white bg-slate-800/80 hover:bg-slate-700 rounded-xl transition-all"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Modal Header */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="w-8 h-8 rounded-xl bg-[#003087]/20 border border-[#0079C1]/50 flex items-center justify-center font-bold text-base text-[#0079C1] shadow-inner">
              <span className="text-[#0079C1] font-black italic">P</span>
              <span className="text-[#00457C] font-black italic -ml-1 text-sm">P</span>
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#003087]/20 border border-[#0079C1]/40 text-[#0079C1] text-xs font-bold">
              <Shield className="w-3.5 h-3.5" />
              <span>PayPal Verified Checkout</span>
            </div>
            {paypalConfig?.mode && (
              <span
                className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${
                  isLiveMode
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : isLiveUnconfigured
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {isLiveMode
                  ? '⚡ PayPal Live'
                  : isLiveUnconfigured
                  ? '⚠ Live Keys Missing'
                  : '🛠️ Sandbox Mode'}
              </span>
            )}
          </div>

          <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
            {successData ? 'Compliance License Confirmed & Active' : `Activate ${planDef.name}`}
          </h3>
          <p className="text-xs text-slate-400 font-sans">
            {successData 
              ? 'Your PayPal subscription is active. Unwatermarked ISO/FDA Audit Dossiers, FMEA seals, and CI/CD Git Gatekeeper tokens are unlocked.'
              : 'Securely subscribe via PayPal with instant Regulatory Dossier license provisioning and Corporate Invoice receipt.'}
          </p>
        </div>

        {/* Success View */}
        {successData ? (
          <div className="space-y-6">
            <div className="p-6 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl space-y-4">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
                <div>
                  <h4 className="text-sm font-bold text-white">PayPal Transaction Successful</h4>
                  <p className="text-xs text-emerald-300 font-sans">
                    Subscription active for <strong className="text-white">{successData.email}</strong>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs">
                <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                  <span className="text-[10px] text-slate-500 block">PayPal Order ID</span>
                  <code className="text-emerald-400 font-bold break-all">{successData.orderId}</code>
                </div>
                <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                  <span className="text-[10px] text-slate-500 block">Payer ID</span>
                  <code className="text-cyan-400 font-bold">{successData.payerId}</code>
                </div>
                <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800 sm:col-span-2">
                  <span className="text-[10px] text-slate-500 block">Assigned License Key</span>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <code className="text-amber-300 font-bold text-xs">{successData.licenseKey}</code>
                    <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                      ACTIVATED
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-3">
              <button
                id="btn-return-workspace"
                onClick={onClose}
                className="w-full py-3 bg-gradient-to-r from-emerald-500 via-cyan-500 to-indigo-600 hover:from-emerald-400 hover:to-indigo-500 text-slate-950 font-bold rounded-xl text-xs flex items-center justify-center gap-2 shadow-lg transition-all"
              >
                <span>Launch Upgraded Workspace</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          /* Checkout Interactive Form */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left Column: Order Summary */}
            <div className="lg:col-span-5 bg-slate-950/80 p-5 rounded-2xl border border-slate-800 space-y-4 text-xs">
              <div className="flex justify-between items-start border-b border-slate-800 pb-3">
                <div>
                  <span className="text-[10px] text-cyan-400 font-bold uppercase tracking-wider block">Selected Plan</span>
                  <h4 className="text-base font-bold text-white">{planDef.name}</h4>
                  <span className="text-[11px] text-slate-400">
                    Billed {billingCycle} {billingCycle === 'annual' && '(-20% off)'}
                  </span>
                </div>
                <div className="text-right">
                  <div className="text-xl font-extrabold text-white">£{currentPrice}</div>
                  <span className="text-[10px] text-slate-400">
                    {billingCycle === 'annual' ? `£${monthlyEquivalent}/mo` : '/month'}
                  </span>
                </div>
              </div>

              {/* Inclusions */}
              <div className="space-y-2 pt-1">
                <span className="text-[10px] text-slate-500 uppercase tracking-wider block font-bold">Includes</span>
                <ul className="space-y-1.5 text-[11px] text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{planDef.aiSynthesesLimit >= 100000 ? 'Unlimited' : planDef.aiSynthesesLimit.toLocaleString()} Formal Z3 Audits / mo</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Unwatermarked ISO 10218, 3691-4 &amp; FDA DHF Exports</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>ISO 14971 FMEA Matrix &amp; Bi-Directional RTM</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>CI/CD GitHub &amp; GitLab Safety Gatekeeper</span>
                  </li>
                </ul>
              </div>

              {/* Currency Selector */}
              <div className="pt-3 border-t border-slate-800/80">
                <label className="block text-[10px] text-slate-400 uppercase mb-1.5 flex items-center gap-1.5">
                  <Globe2 className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Billing Currency</span>
                </label>
                <select
                  id="paypal-currency-select"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-[#0079C1]"
                >
                  <option value="GBP">GBP (£) - British Pound</option>
                  <option value="USD">USD ($) - US Dollar</option>
                  <option value="EUR">EUR (€) - Euro</option>
                  <option value="CAD">CAD ($) - Canadian Dollar</option>
                  <option value="JPY">JPY (¥) - Japanese Yen</option>
                  <option value="AUD">AUD ($) - Australian Dollar</option>
                </select>
              </div>

              {/* Security badge */}
              <div className="p-3 bg-slate-900/60 rounded-xl border border-slate-800/60 flex items-center gap-2.5 text-[10px] text-slate-400">
                <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Encrypted 256-bit TLS connection. PayPal Buyer Protection included.</span>
              </div>
            </div>

            {/* Right Column: Customer Details & PayPal Checkout */}
            <div className="lg:col-span-7 space-y-4">
              
              {/* Account Details Form */}
              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-[10px] text-slate-400 uppercase mb-1 flex items-center gap-1">
                    <Mail className="w-3 h-3 text-cyan-400" />
                    <span>PayPal / Work Email</span>
                  </label>
                  <input
                    id="paypal-input-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="engineer@robotics-lab.ai"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-slate-200 focus:outline-none focus:border-[#0079C1] transition-all"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] text-slate-400 uppercase mb-1 flex items-center gap-1">
                      <User className="w-3 h-3 text-slate-400" />
                      <span>Account Holder</span>
                    </label>
                    <input
                      id="paypal-input-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Dr. Alex Rivera"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-slate-200 focus:outline-none focus:border-[#0079C1]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 uppercase mb-1 flex items-center gap-1">
                      <Building2 className="w-3 h-3 text-slate-400" />
                      <span>Lab / Organization</span>
                    </label>
                    <input
                      id="paypal-input-org"
                      type="text"
                      value={organization}
                      onChange={(e) => setOrganization(e.target.value)}
                      placeholder="Autonomous Lab"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-slate-200 focus:outline-none focus:border-[#0079C1]"
                    />
                  </div>
                </div>
              </div>

              {/* Error Display */}
              {error && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl flex items-start gap-2 text-xs text-rose-300 font-sans">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {isLiveUnconfigured && (
                <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl text-xs text-amber-200 font-sans space-y-1">
                  <div className="font-bold text-amber-300">PayPal Live Credentials Required</div>
                  <p>
                    Set <code className="px-1 bg-slate-900 rounded">PAYPAL_CLIENT_ID</code> and <code className="px-1 bg-slate-900 rounded">PAYPAL_CLIENT_SECRET</code> to your Live app credentials in Secrets to process real payments.
                  </p>
                </div>
              )}

              {isLiveMode ? (
                /* Live Mode: Official PayPal Smart Buttons + Iframe-Safe Hosted Approval Fallback */
                <div className="pt-2 space-y-3">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    Complete Live Payment via PayPal (£{currentPrice} {currency})
                  </span>

                  {!sdkFailed ? (
                    <div className="p-3 rounded-2xl bg-white/95 border border-slate-700 min-h-[110px] flex flex-col justify-center">
                      {isSdkLoading && !sdkReady && (
                        <div className="flex items-center justify-center gap-2 py-4 text-slate-600 text-xs font-sans">
                          <Loader2 className="w-4 h-4 animate-spin text-[#003087]" />
                          <span>Loading PayPal Live Checkout...</span>
                        </div>
                      )}
                      <div ref={paypalButtonsContainerRef} id="paypal-live-buttons-container" />
                    </div>
                  ) : (
                    <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-2xl text-xs text-slate-300 font-sans space-y-1">
                      <div className="font-bold text-cyan-300">PayPal Hosted Checkout Ready</div>
                      <p className="text-[11px] text-slate-400">
                        Embedded PayPal buttons were blocked by browser tracking protection or client configuration—use the direct PayPal.com checkout button below to pay securely.
                      </p>
                    </div>
                  )}

                  {/* Direct PayPal Hosted Checkout (server-created live order + top-level paypal.com approval) */}
                  <div className="pt-1 space-y-2">
                    {pendingApprovalUrl ? (
                      <a
                        id="btn-paypal-hosted-redirect"
                        href={pendingApprovalUrl}
                        target="_top"
                        rel="noopener noreferrer"
                        className="w-full py-3.5 px-4 bg-[#FFC439] hover:bg-[#F2BA36] text-[#003087] font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-sm"
                      >
                        <span>Continue to PayPal.com to Approve Payment</span>
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        id="btn-paypal-hosted-fallback"
                        disabled={isLoading}
                        onClick={handleCreateLiveHostedOrder}
                        className={`w-full px-4 rounded-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer ${
                          sdkFailed
                            ? 'py-3.5 bg-[#FFC439] hover:bg-[#F2BA36] text-[#003087] font-bold text-sm shadow-md'
                            : 'py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700 text-xs'
                        }`}
                      >
                        {isLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : sdkFailed ? (
                          <>
                            <span className="font-extrabold italic tracking-tight text-base">
                              <span className="text-[#003087]">Pay</span>
                              <span className="text-[#0079C1]">Pal</span>
                            </span>
                            <span className="text-xs font-semibold text-slate-900 font-sans">
                              Checkout on PayPal.com (£{currentPrice} {currency})
                            </span>
                            <ExternalLink className="w-4 h-4 text-[#003087]" />
                          </>
                        ) : (
                          <>
                            <ExternalLink className="w-3.5 h-3.5 text-cyan-400" />
                            <span>Popup Blocked? Open Full-Page PayPal Checkout</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ) : !isLiveUnconfigured ? (
                /* Sandbox Mode: One-Click Test Buttons */
                <div className="pt-2 space-y-2.5">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    Select PayPal Payment Option
                  </span>

                  {/* 1. Official PayPal Button (Golden Brand) */}
                  <button
                    id="btn-paypal-standard"
                    disabled={isLoading}
                    onClick={() => {
                      setPaymentMethod('paypal');
                      handleExecuteSandboxPayment('paypal');
                    }}
                    className="w-full py-3.5 px-4 bg-[#FFC439] hover:bg-[#F2BA36] active:bg-[#E2AF32] text-[#003087] font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-50 cursor-pointer"
                  >
                    {isLoading && paymentMethod === 'paypal' ? (
                      <Loader2 className="w-5 h-5 animate-spin text-[#003087]" />
                    ) : (
                      <>
                        <span className="font-extrabold italic tracking-tight text-base">
                          <span className="text-[#003087]">Pay</span>
                          <span className="text-[#0079C1]">Pal</span>
                        </span>
                        <span className="text-xs font-semibold text-slate-800 font-sans ml-1">
                          Pay £{currentPrice} {currency}
                        </span>
                      </>
                    )}
                  </button>

                  {/* 2. PayPal Pay in 4 / Pay Later (Navy Brand) */}
                  <button
                    id="btn-paypal-paylater"
                    disabled={isLoading}
                    onClick={() => {
                      setPaymentMethod('paylater');
                      handleExecuteSandboxPayment('paylater');
                    }}
                    className="w-full py-3 px-4 bg-[#003087] hover:bg-[#00256B] text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-xs disabled:opacity-50 cursor-pointer"
                  >
                    {isLoading && paymentMethod === 'paylater' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                    ) : (
                      <>
                        <span className="font-extrabold italic text-sm">
                          <span className="text-white">Pay</span>
                          <span className="text-[#0079C1]">Pal</span>
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[#0079C1]/40 text-[10px] font-bold">
                          Pay Later (4 × £{(currentPrice / 4).toFixed(2)})
                        </span>
                      </>
                    )}
                  </button>

                  {/* 3. Debit or Credit Card via PayPal Guest Checkout */}
                  <button
                    id="btn-paypal-card"
                    disabled={isLoading}
                    onClick={() => {
                      setPaymentMethod('card');
                      handleExecuteSandboxPayment('card');
                    }}
                    className="w-full py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white font-bold rounded-xl border border-slate-700 shadow transition-all flex items-center justify-center gap-2 text-xs disabled:opacity-50 cursor-pointer"
                  >
                    {isLoading && paymentMethod === 'card' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-200" />
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4 text-cyan-400" />
                        <span>Debit or Credit Card (Processed by PayPal)</span>
                      </>
                    )}
                  </button>
                </div>
              ) : null}

              {/* PayPal Trust and Guarantee note */}
              <div className="text-[10px] text-slate-500 text-center font-sans pt-1">
                By completing payment, you agree to the Terms of Service. Manage or cancel your PayPal subscription anytime in Account Settings.
              </div>
            </div>

          </div>
        )}

      </div>
    </div>
  );
};
