import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import dns from "dns";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import { GoogleGenAI, Type } from "@google/genai";
import { SubscriptionDatabase, StoredSubscription } from "./src/db/subscriptionStore.js";
import { AnalyticsDatabase } from "./src/db/analyticsStore.js";
import { DossierRevisionDatabase, SignOffRole } from "./src/db/dossierStore.js";

dotenv.config();

const app = express();
app.set("trust proxy", 1);
const PORT = 3000;

app.use(express.json({ limit: "10mb" }));

// Lazy initialization for Gemini AI client
let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      aiClient = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
    }
  }
  return aiClient;
}

// Rate-limiting and quota enforcement limits per plan tier
const TIER_QUOTAS: Record<string, { aiLimit: number; name: string }> = {
  developer: { aiLimit: 5, name: "Evaluation Sandbox" },
  pro: { aiLimit: 250, name: "Dossier Pro" },
  team: { aiLimit: 2000, name: "QA Team Studio" },
  enterprise: { aiLimit: 100000, name: "Sovereign Enterprise" },
};

// In-memory request counters per client token/IP
const usageRegistry = new Map<string, { count: number; lastReset: number }>();

function getClientUsage(clientId: string, planTier: string) {
  const now = Date.now();
  const ONE_MONTH_MS = 30 * 24 * 60 * 60 * 1000;
  let record = usageRegistry.get(clientId);

  if (!record || now - record.lastReset > ONE_MONTH_MS) {
    record = { count: 0, lastReset: now };
    usageRegistry.set(clientId, record);
  }

  return record;
}

// Helper to resolve effective plan tier from headers and database subscriptions
function resolvePlanTier(req: express.Request): { plan: string; tierConfig: { aiLimit: number; name: string }; subscription: StoredSubscription | null } {
  const headerPlan = (req.headers["x-user-plan"] as string) || "developer";
  const userEmail = (req.headers["x-user-email"] as string) || (req.query?.email as string);
  const apiToken = (req.headers["x-api-token"] as string) || (req.query?.apiKey as string);
  const orderId = (req.headers["x-order-id"] as string) || (req.query?.orderId as string);

  let sub: StoredSubscription | null = null;
  if (orderId) {
    sub = SubscriptionDatabase.findByOrderId(orderId);
  }
  if (!sub && userEmail) {
    sub = SubscriptionDatabase.findByEmail(userEmail);
  }
  if (!sub && apiToken) {
    sub = SubscriptionDatabase.findByKey(apiToken);
  }

  let effectivePlan = headerPlan;
  if (sub && (sub.status === 'COMPLETED' || sub.status === 'ACTIVE')) {
    effectivePlan = sub.tier;
  }

  const tierConfig = TIER_QUOTAS[effectivePlan] || TIER_QUOTAS.developer;
  return { plan: effectivePlan, tierConfig, subscription: sub };
}

// API Health Check & Quota Status
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    hasApiKey: !!process.env.GEMINI_API_KEY,
    timestamp: new Date().toISOString(),
    tiersSupported: Object.keys(TIER_QUOTAS),
  });
});

// API Endpoint to check quota status for an API key or client
app.get("/api/quota-status", (req, res) => {
  const { plan, tierConfig, subscription } = resolvePlanTier(req);
  const clientId = (req.headers["x-api-token"] as string) || (req.headers["x-user-email"] as string) || req.ip || "anonymous_client";
  const usage = getClientUsage(clientId, plan);

  res.setHeader("X-RateLimit-Limit", tierConfig.aiLimit.toString());
  res.setHeader("X-RateLimit-Remaining", Math.max(0, tierConfig.aiLimit - usage.count).toString());
  res.setHeader("X-RateLimit-Reset", new Date(usage.lastReset + 30 * 24 * 60 * 60 * 1000).toISOString());

  res.json({
    plan,
    planName: tierConfig.name,
    limit: tierConfig.aiLimit,
    used: usage.count,
    remaining: Math.max(0, tierConfig.aiLimit - usage.count),
    isExhausted: usage.count >= tierConfig.aiLimit,
    databaseSubscriptionActive: !!subscription && (subscription.status === 'COMPLETED' || subscription.status === 'ACTIVE'),
    subscriptionDetails: subscription || null,
  });
});

// API Endpoint to decompose complex real-world objectives into the 5-tier AI stack execution pipeline
app.post("/api/decompose-objective", async (req, res) => {
  try {
    const { objective, environment, embodiment } = req.body;
    const { plan, tierConfig } = resolvePlanTier(req);
    const clientId = (req.headers["x-api-token"] as string) || (req.headers["x-user-email"] as string) || req.ip || "anonymous_client";
    const usage = getClientUsage(clientId, plan);

    // Set rate limit headers
    res.setHeader("X-RateLimit-Limit", tierConfig.aiLimit.toString());
    res.setHeader("X-RateLimit-Remaining", Math.max(0, tierConfig.aiLimit - usage.count - 1).toString());
    res.setHeader("X-RateLimit-Reset", new Date(usage.lastReset + 30 * 24 * 60 * 60 * 1000).toISOString());

    // Enforce quota limit barrier
    if (usage.count >= tierConfig.aiLimit) {
      return res.status(429).json({
        error: `Monthly quota barrier reached: ${usage.count}/${tierConfig.aiLimit} Formal Z3 Clause Audits used on ${tierConfig.name}.`,
        barrier: true,
        currentPlan: plan,
        recommendedPlan: plan === "developer" ? "pro" : "team",
        used: usage.count,
        limit: tierConfig.aiLimit,
        featureName: "Formal Z3 Clause Audit Engine",
      });
    }

    if (!objective || typeof objective !== "string") {
      return res.status(400).json({ error: "Objective prompt is required" });
    }

    // Increment usage counter upon valid execution
    usage.count += 1;

    const ai = getGeminiClient();

    // System prompt for physical intelligence stack generation
    const prompt = `You are the lead AI Architect for an Embodied Physical Intelligence System.
Decompose the following real-world autonomous objective into a structured 5-layer physical execution pipeline:

Objective: "${objective}"
Target Environment: "${environment || "Dynamic Industrial / Hazardous Environment"}"
Robotic Embodiment: "${embodiment || "6-DOF Robotic Arm with Bimanual Tactile Grippers & Mobile Base"}"

Provide a detailed response following this exact structure:
1. multimodality: Sensor fusion strategy (RGB, LiDAR, Depth, Tactile, Audio/Thermal), data refresh rates, and primary noise mitigation.
2. worldModel: Generative 3D spatial occupancy grid, friction/gravity prediction, dynamic obstacle trajectory forecasting, and T+1s rollout parameters.
3. reasoning: Chain-of-thought logic steps, safety hazard evaluation matrix, edge-case failure contingency branches, and tree-of-thought node depth.
4. agents: Goal decomposition DAG (Planner, Perception, Controller, Safety Monitor), tool/actuator invocation sequence, and multi-agent consensus protocols.
5. robotics: Inverse kinematics joint targets, torque/force PID feedback loops, end-effector trajectory coordinates, and tactile force limits.
6. simulatedSteps: An array of 4-6 sequential real-time action steps with step title, description, active stack layer, safety status (NORMAL / WARN / CRITICAL), and estimated confidence % (0-100).`;

    if (!ai) {
      // Return structured fallback response if no API key is available
      return res.json({
        fallback: true,
        message: "Generated via local physical architecture engine (No GEMINI_API_KEY configured).",
        multimodality: {
          sensors: ["Dual Intel RealSense RGB-D", "3D Solid-State LiDAR", "FingerSense Tactile Arrays", "Thermal Array"],
          fusionRateHz: 120,
          noiseMitigation: "Kalman Filter + Temporal Point Cloud Smoothing",
          dataVolumeMbps: 450
        },
        worldModel: {
          gridResolutionCm: 1.5,
          predictionHorizonMs: 2000,
          physicsEngine: "DiffPhys-3D Generative Rollout",
          confidenceScore: 98.4
        },
        reasoning: {
          strategy: "Tree-of-Thought with Safety Pruning",
          cotSteps: [
            "Assess structural integrity & dynamic clearances",
            "Evaluate grip force vs object elasticity",
            "Simulate payload momentum transfer",
            "Verify fail-safe fallback path"
          ],
          hazardLevel: "LOW"
        },
        agents: {
          activeAgents: ["PlannerAgent-01", "VisionSensor-02", "RoboArmActuator-03", "SafetySentinel-00"],
          subGoalDAG: "Perceive -> Build Occupancy -> Reason Path -> Execute Actuation -> Verify Force",
          consensusScore: 0.99
        },
        robotics: {
          kinematics: "6-DOF Inverse Kinematics + Nullspace Motion Planning",
          controlFrequencyHz: 1000,
          targetTorqueNm: [12.4, 45.1, 28.9, 14.2, 8.5, 3.1],
          gripForceN: 24.5
        },
        simulatedSteps: [
          {
            stepNumber: 1,
            title: "Multimodal Perception & Scene Scan",
            description: "Fusing 120Hz RGB-D depth point clouds with 3D LiDAR to register environment boundaries and target mesh.",
            activeLayer: "Multimodality",
            status: "NORMAL",
            confidence: 99.2
          },
          {
            stepNumber: 2,
            title: "World Model Spatial Rollout",
            description: "Predicting 2.0s future trajectories of surrounding dynamic obstacles and contact surface friction coefficients.",
            activeLayer: "World Models",
            status: "NORMAL",
            confidence: 97.8
          },
          {
            stepNumber: 3,
            title: "Cognitive Chain-of-Thought Planning",
            description: "Reasoning over path constraints, calculating optimal joint clearance, and validating safety rules.",
            activeLayer: "Reasoning",
            status: "NORMAL",
            confidence: 98.5
          },
          {
            stepNumber: 4,
            title: "Agent Swarm Task Delegation",
            description: "PlannerAgent assigns inverse kinematics computation to ActuatorAgent while SafetySentinel monitors force bounds.",
            activeLayer: "Agents",
            status: "NORMAL",
            confidence: 99.0
          },
          {
            stepNumber: 5,
            title: "Robotic Joint Trajectory Execution",
            description: "Streaming 1000Hz torque commands to 6 joint motors with active tactile force-feedback compliance.",
            activeLayer: "Robotics",
            status: "NORMAL",
            confidence: 99.6
          }
        ]
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.6-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            multimodality: {
              type: Type.OBJECT,
              properties: {
                sensors: { type: Type.ARRAY, items: { type: Type.STRING } },
                fusionRateHz: { type: Type.NUMBER },
                noiseMitigation: { type: Type.STRING },
                dataVolumeMbps: { type: Type.NUMBER }
              },
              required: ["sensors", "fusionRateHz", "noiseMitigation"]
            },
            worldModel: {
              type: Type.OBJECT,
              properties: {
                gridResolutionCm: { type: Type.NUMBER },
                predictionHorizonMs: { type: Type.NUMBER },
                physicsEngine: { type: Type.STRING },
                confidenceScore: { type: Type.NUMBER }
              },
              required: ["physicsEngine", "confidenceScore"]
            },
            reasoning: {
              type: Type.OBJECT,
              properties: {
                strategy: { type: Type.STRING },
                cotSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
                hazardLevel: { type: Type.STRING }
              },
              required: ["strategy", "cotSteps", "hazardLevel"]
            },
            agents: {
              type: Type.OBJECT,
              properties: {
                activeAgents: { type: Type.ARRAY, items: { type: Type.STRING } },
                subGoalDAG: { type: Type.STRING },
                consensusScore: { type: Type.NUMBER }
              },
              required: ["activeAgents", "subGoalDAG"]
            },
            robotics: {
              type: Type.OBJECT,
              properties: {
                kinematics: { type: Type.STRING },
                controlFrequencyHz: { type: Type.NUMBER },
                targetTorqueNm: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                gripForceN: { type: Type.NUMBER }
              },
              required: ["kinematics", "controlFrequencyHz", "gripForceN"]
            },
            simulatedSteps: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  stepNumber: { type: Type.NUMBER },
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  activeLayer: { type: Type.STRING },
                  status: { type: Type.STRING },
                  confidence: { type: Type.NUMBER }
                },
                required: ["stepNumber", "title", "description", "activeLayer", "status", "confidence"]
              }
            }
          },
          required: ["multimodality", "worldModel", "reasoning", "agents", "robotics", "simulatedSteps"]
        }
      }
    });

    const text = response.text;
    if (!text) {
      throw new Error("No response generated from Gemini");
    }

    const data = JSON.parse(text);
    return res.json({ fallback: false, ...data });
  } catch (error: any) {
    console.error("Error in /api/decompose-objective:", error);
    return res.status(500).json({
      error: "Failed to generate objective breakdown",
      details: error.message || String(error)
    });
  }
});

// ==========================================
// PAYPAL PAYMENT GATEWAY & WEBHOOK INTEGRATION
// ==========================================

// Helper to check normalized PayPal mode
function isPayPalLiveMode(): boolean {
  return (process.env.PAYPAL_MODE || 'sandbox').trim().toLowerCase() === 'live';
}

// Helper to get PayPal Base API URL
function getPayPalBaseUrl(): string {
  return isPayPalLiveMode()
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

// Detailed helper to get PayPal OAuth2 Access Token
async function getPayPalAccessTokenDetailed(): Promise<{ token: string | null; error?: string }> {
  const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return { token: null, error: 'Missing PAYPAL_CLIENT_ID or PAYPAL_CLIENT_SECRET in environment Secrets.' };
  }

  try {
    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const response = await fetch(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });

    if (response.ok) {
      const data = await response.json();
      if (data.access_token) {
        return { token: data.access_token };
      }
      return { token: null, error: 'PayPal OAuth response did not include access_token.' };
    } else {
      const errorText = await response.text();
      console.warn('[PayPal Token Error]:', errorText);
      let friendly = `PayPal OAuth rejected credentials (HTTP ${response.status})`;
      try {
        const parsed = JSON.parse(errorText);
        if (parsed.error_description) friendly = parsed.error_description;
        else if (parsed.error) friendly = parsed.error;
      } catch (_) {}
      if (clientId.length < 60) {
        friendly += ` — PAYPAL_CLIENT_ID is only ${clientId.length} chars (PayPal Client IDs are ~80 chars; check if copying cut off at a hyphen '-')`;
      }
      return { token: null, error: friendly };
    }
  } catch (err: any) {
    console.warn('[PayPal Auth Exception]:', err.message);
    return { token: null, error: err.message || 'Network error authenticating with PayPal API' };
  }
}

// Helper to get PayPal OAuth2 Access Token
async function getPayPalAccessToken(): Promise<string | null> {
  const res = await getPayPalAccessTokenDetailed();
  return res.token;
}

const PAYPAL_TIER_PRICES: Record<'pro' | 'team' | 'enterprise', { monthly: number; annual: number; name: string }> = {
  pro: { monthly: 499, annual: 399 * 12, name: 'Dossier Pro (Single Robot Program)' },
  team: { monthly: 1499, annual: 1199 * 12, name: 'QA Team Studio (Multi-Line Compliance)' },
  enterprise: { monthly: 4999, annual: 3999 * 12, name: 'Sovereign Enterprise (Air-Gapped SCIF)' },
};

const ALLOWED_PAYPAL_CURRENCIES = new Set(['GBP', 'USD', 'EUR', 'CAD', 'JPY', 'AUD']);

/**
 * Verify PayPal Webhook cryptographic signature via PayPal REST API
 */
async function verifyPayPalWebhookSignature(
  req: express.Request,
  webhookEvent: any
): Promise<{ verified: boolean; message: string }> {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  const authAlgo = req.headers['paypal-auth-algo'] as string;
  const certUrl = req.headers['paypal-cert-url'] as string;
  const transmissionId = req.headers['paypal-transmission-id'] as string;
  const transmissionSig = req.headers['paypal-transmission-sig'] as string;
  const transmissionTime = req.headers['paypal-transmission-time'] as string;

  // If running in development/sandbox without webhook ID or headers, allow testing
  if (!webhookId || !transmissionSig || !transmissionId) {
    const isDevelopment = !isPayPalLiveMode();
    if (isDevelopment) {
      console.log('[PayPal Webhook] Notice: Webhook signature verification bypassed (Sandbox/Test mode without PAYPAL_WEBHOOK_ID header).');
      return { 
        verified: true, 
        message: 'Verified (Development / Simulated Mode)' 
      };
    }
    return { 
      verified: false, 
      message: 'Missing required PayPal transmission headers or PAYPAL_WEBHOOK_ID' 
    };
  }

  try {
    const accessToken = await getPayPalAccessToken();
    if (!accessToken) {
      return { 
        verified: false, 
        message: 'Could not obtain PayPal OAuth token for signature verification' 
      };
    }

    const verificationPayload = {
      auth_algo: authAlgo,
      cert_url: certUrl,
      transmission_id: transmissionId,
      transmission_sig: transmissionSig,
      transmission_time: transmissionTime,
      webhook_id: webhookId,
      webhook_event: webhookEvent
    };

    const verifyResponse = await fetch(`${getPayPalBaseUrl()}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`
      },
      body: JSON.stringify(verificationPayload)
    });

    if (!verifyResponse.ok) {
      const errText = await verifyResponse.text();
      console.warn('[PayPal Webhook Verify Warning]:', errText);
      return { 
        verified: false, 
        message: `PayPal signature verification API returned status ${verifyResponse.status}` 
      };
    }

    const verifyData = await verifyResponse.json();
    const isSuccess = verifyData.verification_status === 'SUCCESS';

    return {
      verified: isSuccess,
      message: isSuccess ? 'Cryptographically Verified by PayPal API' : `Verification status: ${verifyData.verification_status}`
    };
  } catch (err: any) {
    console.error('[PayPal Webhook Verify Exception]:', err);
    return {
      verified: false,
      message: err.message || 'Signature verification error'
    };
  }
}

// 1. Get PayPal configuration status
app.get("/api/paypal/config", (req, res) => {
  const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
  const isLive = isPayPalLiveMode();
  const hasSecret = !!process.env.PAYPAL_CLIENT_SECRET?.trim();
  const hasWebhook = !!process.env.PAYPAL_WEBHOOK_ID?.trim();
  const configured = !!(clientId && hasSecret);

  res.json({
    configured,
    clientId: clientId ? `${clientId.substring(0, 8)}...` : null,
    fullClientId: clientId || null,
    mode: configured ? (isLive ? 'live' : 'sandbox') : (isLive ? 'live_unconfigured' : 'sandbox_simulation'),
    isLive,
    webhookConfigured: hasWebhook,
    currency: 'GBP',
    supportedTiers: ['pro', 'team', 'enterprise'],
  });
});

// 2. Create PayPal Order
app.post("/api/paypal/create-order", async (req, res) => {
  try {
    const rawTier = String(req.body?.tier || 'pro').toLowerCase();
    if (!['pro', 'team', 'enterprise'].includes(rawTier)) {
      return res.status(400).json({ error: 'Invalid subscription tier requested.' });
    }
    const tier = rawTier as 'pro' | 'team' | 'enterprise';

    const billingCycle: 'monthly' | 'annual' = req.body?.billingCycle === 'annual' ? 'annual' : 'monthly';
    const rawCurrency = String(req.body?.currency || 'GBP').toUpperCase();
    const currency = ALLOWED_PAYPAL_CURRENCIES.has(rawCurrency) ? rawCurrency : 'GBP';
    const email = String(req.body?.email || 'user@example.com').trim();
    const payerName = String(req.body?.payerName || 'Robotics Engineer').trim();
    const organization = String(req.body?.organization || 'Autonomous Systems Lab').trim();

    const planInfo = PAYPAL_TIER_PRICES[tier];
    const amountValue = billingCycle === 'annual' ? planInfo.annual : planInfo.monthly;
    const rawOrigin = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
    const appUrl = rawOrigin.replace(/\/+$/, "");
    const isLive = isPayPalLiveMode();

    const { token: accessToken, error: tokenError } = await getPayPalAccessTokenDetailed();

    if (isLive && !accessToken) {
      return res.status(502).json({
        error: 'PayPal Live authentication failed. Verify PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in Secrets are Live credentials (not Sandbox).',
        details: tokenError,
        mode: 'live',
      });
    }

    if (accessToken) {
      const orderPayload = {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: `aigenesis_${tier}_${Date.now()}`,
            description: `AIGENESIS.SAFETY ${planInfo.name} (${billingCycle})`,
            custom_id: JSON.stringify({ tier, billingCycle, email, organization }),
            amount: {
              currency_code: currency,
              value: amountValue.toFixed(2),
              breakdown: {
                item_total: {
                  currency_code: currency,
                  value: amountValue.toFixed(2)
                }
              }
            },
            items: [
              {
                name: `AIGENESIS.SAFETY ${planInfo.name}`,
                description: `Automated Robotics Regulatory & Safety Dossier Engine • ${billingCycle === 'annual' ? '12 Months' : '1 Month'} License`,
                unit_amount: {
                  currency_code: currency,
                  value: amountValue.toFixed(2)
                },
                quantity: '1',
                category: 'DIGITAL_GOODS'
              }
            ]
          }
        ],
        application_context: {
          brand_name: 'AIGENESIS.SAFETY',
          landing_page: 'NO_PREFERENCE',
          user_action: 'PAY_NOW',
          return_url: `${appUrl}?paypal_status=success&tier=${tier}&cycle=${billingCycle}`,
          cancel_url: `${appUrl}?paypal_status=cancelled`
        }
      };

      const response = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
          'Prefer': 'return=representation'
        },
        body: JSON.stringify(orderPayload)
      });

      if (response.ok) {
        const orderData = await response.json();
        const approveLink = orderData.links?.find((l: any) => l.rel === 'approve' || l.rel === 'payer-action')?.href;

        // Save pending order into database (license & API key withheld until capture completes)
        SubscriptionDatabase.upsert({
          orderId: orderData.id,
          payerEmail: email,
          payerName,
          tier,
          billingCycle,
          status: 'CREATED',
          amount: amountValue,
          currency,
          licenseKey: '',
          apiKey: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });

        return res.json({
          orderId: orderData.id,
          status: orderData.status,
          mode: isLive ? 'live' : 'sandbox',
          approvalUrl: approveLink,
          tier,
          billingCycle,
          amount: amountValue,
          currency,
          planName: planInfo.name
        });
      } else {
        const errText = await response.text();
        console.warn(`[PayPal Create Order ${isLive ? 'Live' : 'Sandbox'} Error]:`, errText);
        if (isLive) {
          let details = `PayPal API returned HTTP ${response.status}`;
          try {
            const parsed = JSON.parse(errText);
            details = parsed.details?.[0]?.description || parsed.message || details;
          } catch (_) {}
          return res.status(response.status >= 400 && response.status < 500 ? 400 : 502).json({
            error: 'PayPal Live order creation failed.',
            details,
            mode: 'live',
          });
        }
      }
    }

    // Strict guard: never fall back to simulated orders in Live mode
    if (isLive) {
      return res.status(502).json({
        error: 'PayPal Live checkout is unavailable. Check Live REST credentials and try again.',
        mode: 'live',
      });
    }

    // High-Fidelity Sandbox / Simulation Order Creation (Sandbox mode only)
    const simulatedOrderId = `PAYPAL-ORD-${tier.toUpperCase()}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    const simulatedLicenseKey = `PAYPAL-AIGEN-${tier.toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    const simulatedApiKey = `pp_sbx_${Math.random().toString(36).substring(2, 10)}`;

    SubscriptionDatabase.upsert({
      orderId: simulatedOrderId,
      payerEmail: email,
      payerName,
      tier,
      billingCycle,
      status: 'APPROVED',
      amount: amountValue,
      currency,
      licenseKey: simulatedLicenseKey,
      apiKey: simulatedApiKey,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    return res.json({
      orderId: simulatedOrderId,
      status: 'CREATED',
      mode: 'sandbox',
      licenseKey: simulatedLicenseKey,
      apiKey: simulatedApiKey,
      tier,
      billingCycle,
      amount: amountValue,
      currency,
      planName: planInfo.name,
      approvalUrl: `${appUrl}?paypal_status=success&order_id=${simulatedOrderId}&tier=${tier}&cycle=${billingCycle}`
    });
  } catch (error: any) {
    console.error('Error creating PayPal order:', error);
    return res.status(500).json({
      error: 'Failed to create PayPal order',
      details: error.message || String(error)
    });
  }
});

// 3. Capture PayPal Order
app.post("/api/paypal/capture-order", async (req, res) => {
  try {
    const rawOrderId = String(req.body?.orderId || '').trim();
    if (!rawOrderId || !/^[A-Za-z0-9_-]{4,64}$/.test(rawOrderId)) {
      return res.status(400).json({ error: 'Valid PayPal Order ID is required' });
    }
    const orderId = rawOrderId;

    const rawTier = String(req.body?.tier || 'pro').toLowerCase();
    const fallbackTier: 'pro' | 'team' | 'enterprise' = ['pro', 'team', 'enterprise'].includes(rawTier)
      ? (rawTier as 'pro' | 'team' | 'enterprise')
      : 'pro';
    const fallbackCycle: 'monthly' | 'annual' = req.body?.billingCycle === 'annual' ? 'annual' : 'monthly';
    const fallbackEmail = String(req.body?.email || 'user@example.com').trim();
    const isLive = isPayPalLiveMode();

    const existingSub = SubscriptionDatabase.findByOrderId(orderId);

    if (isLive) {
      if (orderId.startsWith('PAYPAL-ORD-') || orderId.startsWith('PAYPAL-TEST-')) {
        return res.status(400).json({
          error: 'Simulated sandbox order IDs cannot be captured in PayPal Live mode.',
          mode: 'live',
        });
      }

      // Idempotent return if this live order was already captured & verified
      if (existingSub && (existingSub.status === 'COMPLETED' || existingSub.status === 'ACTIVE') && existingSub.licenseKey) {
        return res.json({
          success: true,
          status: 'COMPLETED',
          orderId,
          payerId: existingSub.payerId || 'PAYER_LIVE',
          payerEmail: existingSub.payerEmail,
          licenseKey: existingSub.licenseKey,
          tier: existingSub.tier,
          subscription: existingSub,
          mode: 'live',
          alreadyCaptured: true,
        });
      }

      const { token: accessToken, error: tokenError } = await getPayPalAccessTokenDetailed();
      if (!accessToken) {
        return res.status(502).json({
          error: 'PayPal Live authentication failed during capture.',
          details: tokenError,
          mode: 'live',
        });
      }

      let captureData: any = null;
      const response = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
          'Prefer': 'return=representation'
        }
      });

      if (response.ok) {
        captureData = await response.json();
      } else {
        const errText = await response.text();
        let issue: string | undefined;
        let description: string | undefined;
        let message = `PayPal capture failed (HTTP ${response.status})`;
        try {
          const parsed = JSON.parse(errText);
          issue = parsed.details?.[0]?.issue;
          description = parsed.details?.[0]?.description;
          if (parsed.message) message = parsed.message;
        } catch (_) {}

        if (issue === 'ORDER_ALREADY_CAPTURED') {
          const verifyRes = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
            headers: { 'Authorization': `Bearer ${accessToken}` }
          });
          if (verifyRes.ok) {
            captureData = await verifyRes.json();
          }
        }

        if (!captureData) {
          const statusCode = response.status === 422 ? 402 : (response.status >= 400 && response.status < 500 ? 400 : 502);
          return res.status(statusCode).json({
            error: issue === 'ORDER_NOT_APPROVED'
              ? 'Payment has not been approved in PayPal yet. Please approve the payment in PayPal first.'
              : message,
            issue,
            details: description || message,
            mode: 'live',
          });
        }
      }

      if (captureData.status !== 'COMPLETED') {
        return res.status(402).json({
          error: `PayPal order status is ${captureData.status || 'UNKNOWN'} (payment not completed).`,
          status: captureData.status,
          mode: 'live',
        });
      }

      let customMeta: any = {};
      try {
        const rawCustom = captureData.purchase_units?.[0]?.custom_id;
        if (rawCustom) customMeta = JSON.parse(rawCustom);
      } catch (_) {}

      const resolvedTier: 'pro' | 'team' | 'enterprise' =
        (existingSub?.tier && ['pro', 'team', 'enterprise'].includes(existingSub.tier) ? existingSub.tier as 'pro' | 'team' | 'enterprise' : null)
        || (['pro', 'team', 'enterprise'].includes(customMeta.tier) ? customMeta.tier : fallbackTier);
      const resolvedCycle: 'monthly' | 'annual' =
        existingSub?.billingCycle || (customMeta.billingCycle === 'annual' ? 'annual' : fallbackCycle);

      const expectedPrice = resolvedCycle === 'annual'
        ? PAYPAL_TIER_PRICES[resolvedTier].annual
        : PAYPAL_TIER_PRICES[resolvedTier].monthly;

      const payerEmail = captureData.payer?.email_address || existingSub?.payerEmail || customMeta.email || fallbackEmail;
      const payerId = captureData.payer?.payer_id || 'PAYER_LIVE';
      const captureAmountObj = captureData.purchase_units?.[0]?.payments?.captures?.[0]?.amount
        || captureData.purchase_units?.[0]?.amount;
      const amount = parseFloat(captureAmountObj?.value || String(expectedPrice));
      const currency = captureAmountObj?.currency_code || existingSub?.currency || 'GBP';
      const licenseKey = `PAYPAL-AIGEN-${resolvedTier.toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

      const updatedSub = SubscriptionDatabase.upsert({
        orderId,
        payerId,
        payerEmail,
        payerName: existingSub?.payerName,
        tier: resolvedTier,
        billingCycle: resolvedCycle,
        status: 'COMPLETED',
        amount,
        currency,
        licenseKey,
        apiKey: `pp_live_${Math.random().toString(36).substring(2, 10)}`,
        createdAt: existingSub?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      return res.json({
        success: true,
        status: 'COMPLETED',
        orderId,
        payerId,
        payerEmail,
        licenseKey,
        tier: resolvedTier,
        subscription: updatedSub,
        mode: 'live'
      });
    }

    // Sandbox Mode: Try real Sandbox REST API if token available and not a simulated ID
    const accessToken = await getPayPalAccessToken();
    if (accessToken && !orderId.startsWith('PAYPAL-ORD-')) {
      try {
        const response = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${accessToken}`,
            'Prefer': 'return=representation'
          }
        });

        if (response.ok) {
          const captureData = await response.json();
          const resolvedTier = existingSub?.tier && ['pro', 'team', 'enterprise'].includes(existingSub.tier)
            ? (existingSub.tier as 'pro' | 'team' | 'enterprise')
            : fallbackTier;
          const resolvedCycle = existingSub?.billingCycle || fallbackCycle;
          const expectedPrice = resolvedCycle === 'annual'
            ? PAYPAL_TIER_PRICES[resolvedTier].annual
            : PAYPAL_TIER_PRICES[resolvedTier].monthly;
          const payerEmail = captureData.payer?.email_address || fallbackEmail;
          const payerId = captureData.payer?.payer_id || 'PAYER_SANDBOX';
          const licenseKey = `PAYPAL-AIGEN-${resolvedTier.toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
          const amount = parseFloat(captureData.purchase_units?.[0]?.payments?.captures?.[0]?.amount?.value || String(expectedPrice));
          const currency = captureData.purchase_units?.[0]?.payments?.captures?.[0]?.amount?.currency_code || 'GBP';

          const updatedSub = SubscriptionDatabase.upsert({
            orderId,
            payerId,
            payerEmail,
            tier: resolvedTier,
            billingCycle: resolvedCycle,
            status: 'COMPLETED',
            amount,
            currency,
            licenseKey,
            apiKey: `pp_sbx_${Math.random().toString(36).substring(2, 10)}`,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });

          return res.json({
            success: true,
            status: 'COMPLETED',
            orderId,
            payerId,
            payerEmail,
            licenseKey,
            tier: resolvedTier,
            subscription: updatedSub,
            mode: 'sandbox'
          });
        }
      } catch (captureErr: any) {
        console.warn('[PayPal Capture Sandbox Exception]:', captureErr.message);
      }
    }

    // Sandbox / Simulation Order Capture
    const matchedTier = PAYPAL_TIER_PRICES[fallbackTier];
    const amount = fallbackCycle === 'annual' ? matchedTier.annual : matchedTier.monthly;
    const licenseKey = `PAYPAL-AIGEN-${fallbackTier.toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    const payerId = `PAYER-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    const savedSub = SubscriptionDatabase.upsert({
      orderId,
      payerId,
      payerEmail: fallbackEmail,
      tier: fallbackTier,
      billingCycle: fallbackCycle,
      status: 'COMPLETED',
      amount,
      currency: 'GBP',
      licenseKey,
      apiKey: `pp_sbx_${Math.random().toString(36).substring(2, 10)}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    return res.json({
      success: true,
      status: 'COMPLETED',
      orderId,
      payerId,
      payerEmail: fallbackEmail,
      licenseKey,
      tier: fallbackTier,
      subscription: savedSub,
      mode: 'sandbox'
    });
  } catch (error: any) {
    console.error('Error capturing PayPal order:', error);
    return res.status(500).json({
      error: 'Failed to capture PayPal order',
      details: error.message || String(error)
    });
  }
});

// 4. PayPal Webhook Listener with Cryptographic Signature Verification & DB Sync
app.post("/api/paypal/webhook", express.json(), async (req, res) => {
  try {
    const webhookEvent = req.body;
    const eventType = webhookEvent.event_type;
    const eventId = webhookEvent.id || `evt_${Date.now()}`;
    const resource = webhookEvent.resource || {};

    console.log(`[PayPal Webhook] Incoming Event: ${eventType} (ID: ${eventId})`);

    // Step 1: Verify PayPal Cryptographic Webhook Signature
    const verification = await verifyPayPalWebhookSignature(req, webhookEvent);

    // Record webhook log entry into Database
    SubscriptionDatabase.logWebhook({
      id: eventId,
      eventType: eventType || 'UNKNOWN',
      summary: webhookEvent.summary || `PayPal event: ${eventType}`,
      verified: verification.verified,
      resourceId: resource.id || resource.order_id,
      resourceType: resource.resource_type || webhookEvent.resource_type,
      payloadExcerpt: {
        event_type: eventType,
        create_time: webhookEvent.create_time,
        status: resource.status,
        custom_id: resource.custom_id,
        amount: resource.amount
      }
    });

    if (!verification.verified) {
      console.warn(`[PayPal Webhook Rejected]: Signature verification failed - ${verification.message}`);
      return res.status(401).json({
        error: 'Invalid PayPal webhook signature',
        details: verification.message
      });
    }

    // Step 2: Extract & Parse Resource Metadata
    const orderId = resource.supplementary_data?.related_ids?.order_id || resource.id || `pp_${Date.now()}`;
    const customIdStr = resource.custom_id || resource.purchase_units?.[0]?.custom_id;
    let targetTier: 'developer' | 'pro' | 'team' | 'enterprise' = 'pro';
    let targetEmail = resource.payer?.email_address || resource.subscriber?.email_address || 'customer@paypal.com';
    let billingCycle: 'monthly' | 'annual' = 'monthly';

    if (customIdStr) {
      try {
        const parsed = JSON.parse(customIdStr);
        if (parsed.tier) targetTier = parsed.tier;
        if (parsed.email) targetEmail = parsed.email;
        if (parsed.billingCycle) billingCycle = parsed.billingCycle;
      } catch (_) {}
    }

    const defaultTierAmount = targetTier === 'enterprise' ? 4999 : targetTier === 'team' ? 1499 : 499;
    const amount = parseFloat(resource.amount?.value || resource.billing_info?.last_payment?.amount?.value || String(defaultTierAmount));
    const currency = resource.amount?.currency_code || resource.billing_info?.last_payment?.amount?.currency_code || 'GBP';

    // Step 3: Handle Event Types and Automatically Update Database Subscription State
    let databaseAction = 'processed';

    switch (eventType) {
      // Successful one-time payment or invoice capture
      case 'PAYMENT.CAPTURE.COMPLETED':
      case 'CHECKOUT.ORDER.APPROVED': {
        const isCompleted = eventType === 'PAYMENT.CAPTURE.COMPLETED';
        SubscriptionDatabase.updateStatus(orderId, isCompleted ? 'COMPLETED' : 'APPROVED', {
          payerEmail: targetEmail,
          tier: targetTier,
          billingCycle,
          amount,
          currency,
          lastWebhookEvent: eventType
        });
        databaseAction = `Subscription ${orderId} upgraded to ${targetTier.toUpperCase()} (${isCompleted ? 'COMPLETED' : 'APPROVED'})`;
        break;
      }

      // Subscription Activated / Renewed
      case 'BILLING.SUBSCRIPTION.ACTIVATED':
      case 'BILLING.SUBSCRIPTION.CREATED':
      case 'BILLING.SUBSCRIPTION.RE-ACTIVATED': {
        SubscriptionDatabase.updateStatus(orderId, 'ACTIVE', {
          payerEmail: targetEmail,
          tier: targetTier,
          billingCycle,
          amount,
          currency,
          lastWebhookEvent: eventType
        });
        databaseAction = `Recurring subscription ${orderId} set to ACTIVE (${targetTier})`;
        break;
      }

      // Refunded or Charged Back / Reversed -> Downgrade plan
      case 'PAYMENT.CAPTURE.REFUNDED':
      case 'PAYMENT.CAPTURE.REVERSED': {
        SubscriptionDatabase.updateStatus(orderId, 'REFUNDED', {
          tier: 'developer',
          lastWebhookEvent: eventType
        });
        databaseAction = `Subscription ${orderId} downgraded to DEVELOPER (REFUNDED)`;
        break;
      }

      // Denied or Declined Payment
      case 'PAYMENT.CAPTURE.DENIED':
      case 'PAYMENT.CAPTURE.DECLINED': {
        SubscriptionDatabase.updateStatus(orderId, 'DENIED', {
          tier: 'developer',
          lastWebhookEvent: eventType
        });
        databaseAction = `Subscription ${orderId} marked as DENIED`;
        break;
      }

      // Subscription Cancelled, Expired, or Suspended -> Downgrade plan
      case 'BILLING.SUBSCRIPTION.CANCELLED':
      case 'BILLING.SUBSCRIPTION.SUSPENDED':
      case 'BILLING.SUBSCRIPTION.EXPIRED': {
        SubscriptionDatabase.updateStatus(orderId, 'CANCELLED', {
          tier: 'developer',
          lastWebhookEvent: eventType
        });
        databaseAction = `Subscription ${orderId} cancelled, reset to DEVELOPER tier`;
        break;
      }

      // Dispute opened
      case 'CUSTOMER.DISPUTE.CREATED': {
        console.warn(`[PayPal Webhook Dispute]: Dispute created for resource ${resource.disputed_transactions?.[0]?.buyer_transaction_id || orderId}`);
        databaseAction = `Dispute recorded for ${orderId}`;
        break;
      }

      default: {
        console.log(`[PayPal Webhook]: Event type ${eventType} logged without state mutation.`);
        databaseAction = `Logged event ${eventType}`;
        break;
      }
    }

    console.log(`[PayPal Webhook DB Sync]: ${databaseAction}`);

    return res.status(200).json({
      received: true,
      verified: true,
      eventId,
      eventType,
      action: databaseAction,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    console.error('[PayPal Webhook Exception]:', error);
    return res.status(500).json({ 
      error: 'PayPal webhook processing error',
      details: error.message || String(error)
    });
  }
});

// 5. Test/Simulate PayPal Webhook Endpoint (Sandbox Diagnostic Only)
app.post("/api/paypal/test-webhook", express.json(), (req, res) => {
  if (isPayPalLiveMode()) {
    return res.status(403).json({
      error: 'Simulated webhook endpoint is disabled in PayPal Live mode.'
    });
  }

  const { eventType = 'PAYMENT.CAPTURE.COMPLETED', email = 'engineer@robotics-lab.ai', tier = 'pro' } = req.body;
  const orderId = `PAYPAL-TEST-${Date.now().toString(36).toUpperCase()}`;

  const status = eventType === 'PAYMENT.CAPTURE.REFUNDED' || eventType === 'BILLING.SUBSCRIPTION.CANCELLED'
    ? 'CANCELLED' 
    : 'COMPLETED';

  const updatedTier = status === 'CANCELLED' ? 'developer' : tier;

  const subscription = SubscriptionDatabase.updateStatus(orderId, status as any, {
    payerEmail: email,
    tier: updatedTier as any,
    billingCycle: 'annual',
    amount: updatedTier === 'enterprise' ? 3999 * 12 : updatedTier === 'team' ? 1199 * 12 : 399 * 12,
    currency: 'GBP',
    lastWebhookEvent: eventType
  });

  SubscriptionDatabase.logWebhook({
    id: `TEST-EVT-${Date.now()}`,
    eventType,
    summary: `Simulated Diagnostic Webhook: ${eventType}`,
    verified: true,
    resourceId: orderId,
    resourceType: 'capture',
    payloadExcerpt: { simulated: true, tier: updatedTier, email }
  });

  res.json({
    success: true,
    message: `Simulated webhook ${eventType} executed. Database updated.`,
    subscription
  });
});

// 6. Get Webhook Logs for Admin / Diagnostic Auditing
app.get("/api/paypal/webhook-logs", (req, res) => {
  const logs = SubscriptionDatabase.getLogs(50);
  res.json({
    count: logs.length,
    logs
  });
});

// 7. Get User Subscription Status & Database Record
app.get("/api/paypal/subscription-status", (req, res) => {
  const email = (req.query.email as string) || (req.headers["x-user-email"] as string);
  const orderId = (req.query.orderId as string) || (req.headers["x-order-id"] as string);
  const apiKey = (req.query.apiKey as string) || (req.headers["x-api-token"] as string);

  let subscription: StoredSubscription | null = null;

  if (orderId) {
    subscription = SubscriptionDatabase.findByOrderId(orderId);
  } else if (email) {
    subscription = SubscriptionDatabase.findByEmail(email);
  } else if (apiKey) {
    subscription = SubscriptionDatabase.findByKey(apiKey);
  }

  if (subscription) {
    return res.json({
      hasSubscription: true,
      active: subscription.status === 'COMPLETED' || subscription.status === 'ACTIVE',
      subscription,
      tier: subscription.tier,
      quotaLimits: TIER_QUOTAS[subscription.tier] || TIER_QUOTAS.developer
    });
  }

  return res.json({
    hasSubscription: false,
    active: false,
    tier: 'developer',
    quotaLimits: TIER_QUOTAS.developer
  });
});

// 8. Verify PayPal Order or License
app.get("/api/paypal/verify/:orderId", (req, res) => {
  const { orderId } = req.params;
  const subscription = SubscriptionDatabase.findByOrderId(orderId);

  if (subscription) {
    return res.json({
      valid: true,
      subscription
    });
  }

  return res.json({
    valid: false,
    message: 'PayPal order or license record not found in database'
  });
});

// ==========================================
// EXECUTIVE ANALYTICS & VISITOR TELEMETRY API
// ==========================================

// 1. Record live client telemetry event
app.post("/api/analytics/track", (req, res) => {
  try {
    const eventData = req.body;
    const ip = req.ip || (req.headers["x-forwarded-for"] as string) || "127.0.0.1";
    const userAgent = req.headers["user-agent"] || "";

    const recorded = AnalyticsDatabase.recordEvent(eventData, ip, userAgent);
    res.json({ success: true, eventId: recorded.id });
  } catch (err: any) {
    console.error("Error in /api/analytics/track:", err);
    res.status(500).json({ error: "Failed to record event" });
  }
});

// 2. Fetch aggregated analytics overview
app.get("/api/analytics/stats", (req, res) => {
  try {
    const mode = (req.query.mode as 'real' | 'all') || 'real';
    const stats = AnalyticsDatabase.getStats(mode);
    res.json(stats);
  } catch (err: any) {
    console.error("Error in /api/analytics/stats:", err);
    res.status(500).json({ error: "Failed to fetch analytics stats" });
  }
});

// 3. Fetch identified B2B enterprise accounts list
app.get("/api/analytics/companies", (req, res) => {
  try {
    const industry = req.query.industry as string | undefined;
    const query = req.query.query as string | undefined;
    const mode = ((req.query.mode as string) === 'all' ? 'all' : 'real') as 'real' | 'all';
    const companies = AnalyticsDatabase.getCompanies({ industry, query, mode });
    res.json({ count: companies.length, companies });
  } catch (err: any) {
    console.error("Error in /api/analytics/companies:", err);
    res.status(500).json({ error: "Failed to fetch companies" });
  }
});

// 3b. Purge demo placeholder companies from store
app.post("/api/analytics/purge-demo", (req, res) => {
  try {
    const result = AnalyticsDatabase.purgeDemoCompanies();
    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("Error in /api/analytics/purge-demo:", err);
    res.status(500).json({ error: "Failed to purge demo companies" });
  }
});

// 4. Simulate an incoming B2B visitor for testing alerts & deanonymization
app.post("/api/analytics/simulate", (req, res) => {
  try {
    const preset = req.body?.preset;
    const company = AnalyticsDatabase.simulateVisitor(preset);
    res.json({ success: true, company });
  } catch (err: any) {
    console.error("Error in /api/analytics/simulate:", err);
    res.status(500).json({ error: "Failed to simulate visitor" });
  }
});

// 5. Export identified leads to CSV for HubSpot/Salesforce CRM
app.get("/api/analytics/export-csv", (req, res) => {
  try {
    const csv = AnalyticsDatabase.exportLeadsCsv();
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="aigenesis_deanonymized_b2b_leads.csv"');
    res.send(csv);
  } catch (err: any) {
    console.error("Error in /api/analytics/export-csv:", err);
    res.status(500).json({ error: "Failed to generate CSV" });
  }
});

// ==========================================
// SEARCH ENGINE OPTIMIZATION (SEO) ENDPOINTS
// ==========================================

// Serve robots.txt for Googlebot, Bingbot & web crawlers
app.get(["/robots.txt", "/api/robots"], (req, res) => {
  const host = req.get("host") || "aigenesis.tech";
  const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const baseUrl = `${protocol}://${host}`;

  const robotsContent = `# User-Agent configuration for Googlebot and modern search crawlers
User-agent: *
Allow: /
Allow: /index.html
Allow: /sitemap.xml
Allow: /api/health
Allow: /api/quota-status

# Disallow private webhook and diagnostics endpoints
Disallow: /api/paypal/webhook
Disallow: /api/paypal/test-webhook
Disallow: /api/paypal/webhook-logs
Disallow: /data/

# Sitemap reference
Sitemap: ${baseUrl}/sitemap.xml
`;

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(robotsContent);
});

// Serve dynamic XML Sitemap for Google Search Console
app.get(["/sitemap.xml", "/api/sitemap"], (req, res) => {
  const host = req.get("host") || "aigenesis.tech";
  const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const baseUrl = `${protocol}://${host}`;
  const today = new Date().toISOString().split("T")[0];

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"
        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9
        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
    <image:image>
      <image:loc>https://images.unsplash.com/photo-1485827404703-89b55fcc595e?auto=format&amp;fit=crop&amp;w=1200&amp;h=630&amp;q=80</image:loc>
      <image:title>AIGENESIS Physical AI Platform</image:title>
      <image:caption>Operational Physical AI Stack and Robotics Simulation Platform</image:caption>
    </image:image>
  </url>
  <url>
    <loc>${baseUrl}/#pricing</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${baseUrl}/#objectives</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/#simulation</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/#slam</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>${baseUrl}/#pid</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>${baseUrl}/#ik</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>${baseUrl}/#bt</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>${baseUrl}/#swarm</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/#urdf</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/#ros2</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/#safety</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${baseUrl}/#stress</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>
</urlset>`;

  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(sitemapXml);
});

// ============================================================================
// HIGH-DELIVERABILITY 1:1 OUTREACH, ADMIN PASSCODE AUTH & DOMAIN CHECKS
// ============================================================================

const ADMIN_DATA_DIR = process.env.VERCEL
  ? path.join("/tmp", "aigenesis-data")
  : path.join(process.cwd(), "data");
const OUTREACH_ADMIN_FILE = path.join(ADMIN_DATA_DIR, "outreach_admin.json");
const OUTREACH_SESSION_SECRET =
  (process.env.ADMIN_SESSION_SECRET || "").trim() || crypto.randomBytes(32).toString("hex");
const revokedOutreachTokens = new Set<string>();
const outreachLoginAttempts = new Map<string, { count: number; resetAt: number }>();

function getEnvOutreachPasscode(): string | null {
  const val = (process.env.OUTREACH_ADMIN_PASSCODE || process.env.outreach_admin_passcode || "").trim();
  return val.length > 0 ? val : null;
}

function getOutreachAuthMode(): "env" | "claimed" | "unclaimed" {
  if (getEnvOutreachPasscode()) return "env";
  if (fs.existsSync(OUTREACH_ADMIN_FILE)) return "claimed";
  return "unclaimed";
}

function verifyOutreachPasscode(candidate: string): boolean {
  const envPass = getEnvOutreachPasscode();
  if (envPass) {
    const a = crypto.createHash("sha256").update(candidate).digest();
    const b = crypto.createHash("sha256").update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }

  if (!fs.existsSync(OUTREACH_ADMIN_FILE)) return false;
  try {
    const stored = JSON.parse(fs.readFileSync(OUTREACH_ADMIN_FILE, "utf-8"));
    if (!stored?.salt || !stored?.hash) return false;
    const derived = crypto.scryptSync(candidate, stored.salt, 64);
    const expected = Buffer.from(stored.hash, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function issueOutreachBearerToken(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
  const payload = {
    role: "outreach_admin",
    jti: crypto.randomBytes(12).toString("hex"),
    exp: expiresAt,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", OUTREACH_SESSION_SECRET)
    .update(encodedPayload)
    .digest("base64url");
  return { token: `${encodedPayload}.${sig}`, expiresAt };
}

function verifyOutreachBearerToken(req: express.Request): { valid: boolean; jti?: string } {
  const authHeader = String(req.headers["authorization"] || "");
  if (!authHeader.startsWith("Bearer ")) return { valid: false };
  const token = authHeader.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };

  const [encodedPayload, providedSig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", OUTREACH_SESSION_SECRET)
    .update(encodedPayload)
    .digest("base64url");

  const a = Buffer.from(providedSig, "utf-8");
  const b = Buffer.from(expectedSig, "utf-8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf-8"));
    if (payload?.role !== "outreach_admin" || typeof payload?.exp !== "number" || payload.exp <= Date.now()) {
      return { valid: false };
    }
    if (!payload.jti || revokedOutreachTokens.has(payload.jti)) {
      return { valid: false };
    }
    return { valid: true, jti: payload.jti };
  } catch {
    return { valid: false };
  }
}

function requireOutreachAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const verification = verifyOutreachBearerToken(req);
  if (!verification.valid) {
    return res.status(401).json({
      error: "Admin passcode required to access outreach email actions.",
      requiresPasscode: true,
    });
  }
  next();
}

function checkOutreachRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const record = outreachLoginAttempts.get(ip);
  if (!record || now > record.resetAt) {
    return { allowed: true };
  }
  if (record.count >= 8) {
    return { allowed: false, retryAfterSec: Math.ceil((record.resetAt - now) / 1000) };
  }
  return { allowed: true };
}

function recordOutreachFailure(ip: string) {
  const now = Date.now();
  const WINDOW_MS = 15 * 60 * 1000;
  const existing = outreachLoginAttempts.get(ip);
  if (!existing || now > existing.resetAt) {
    outreachLoginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    existing.count += 1;
  }
}

function resolveConfiguredFromAddress(): string | null {
  const candidates = [
    process.env.EMAIL_FROM,
    process.env.email_from,
    process.env.SMTP_USER,
  ]
    .map((v) => (v || "").trim())
    .filter(Boolean);

  return candidates.find((v) => v.includes("@")) || candidates[0] || null;
}

app.get("/api/email/auth-status", (req, res) => {
  res.json({
    mode: getOutreachAuthMode(),
    authenticated: verifyOutreachBearerToken(req).valid,
  });
});

app.post("/api/email/claim-admin", (req, res) => {
  if (getEnvOutreachPasscode()) {
    return res.status(403).json({
      error: "Admin passcode is already managed via server Secrets (OUTREACH_ADMIN_PASSCODE).",
    });
  }

  const passcode = String(req.body?.passcode || "");
  if (passcode.length < 8 || passcode.length > 128) {
    return res.status(400).json({ error: "Passcode must be between 8 and 128 characters." });
  }

  try {
    if (!fs.existsSync(ADMIN_DATA_DIR)) {
      fs.mkdirSync(ADMIN_DATA_DIR, { recursive: true });
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(passcode, salt, 64).toString("hex");
    fs.writeFileSync(
      OUTREACH_ADMIN_FILE,
      JSON.stringify({ salt, hash, claimedAt: new Date().toISOString() }, null, 2),
      { encoding: "utf-8", flag: "wx" }
    );

    const session = issueOutreachBearerToken();
    return res.json({
      claimed: true,
      authenticated: true,
      mode: "claimed",
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch (err: any) {
    if (err?.code === "EEXIST") {
      return res.status(403).json({
        error: "Admin passcode has already been claimed. Enter your passcode to unlock.",
      });
    }
    return res.status(500).json({ error: "Failed to save admin passcode." });
  }
});

app.post("/api/email/login", (req, res) => {
  const ip = req.ip || (req.headers["x-forwarded-for"] as string) || "unknown";
  const rate = checkOutreachRateLimit(ip);
  if (!rate.allowed) {
    return res.status(429).json({
      error: `Too many failed passcode attempts. Try again in ${rate.retryAfterSec}s.`,
    });
  }

  const mode = getOutreachAuthMode();
  if (mode === "unclaimed") {
    return res.status(400).json({
      error: "Admin passcode has not been set up yet. Complete first-run setup first.",
      mode: "unclaimed",
    });
  }

  const passcode = String(req.body?.passcode || "");
  if (!passcode || !verifyOutreachPasscode(passcode)) {
    recordOutreachFailure(ip);
    return res.status(401).json({ error: "Incorrect admin passcode." });
  }

  outreachLoginAttempts.delete(ip);
  const session = issueOutreachBearerToken();
  return res.json({
    authenticated: true,
    mode,
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

app.post("/api/email/logout", (req, res) => {
  const verified = verifyOutreachBearerToken(req);
  if (verified.valid && verified.jti) {
    revokedOutreachTokens.add(verified.jti);
  }
  return res.json({ ok: true });
});

app.get("/api/email/config", (req, res) => {
  const hasResend = Boolean(process.env.RESEND_API_KEY || process.env.resend_api_key);
  const hasSmtp = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const provider = hasResend ? "resend" : hasSmtp ? "smtp" : "draft-only";
  const configuredFrom = resolveConfiguredFromAddress();
  const effectiveFrom =
    configuredFrom && configuredFrom.includes("@")
      ? configuredFrom
      : "info@aigenesis.tech";

  const isAdmin = verifyOutreachBearerToken(req).valid;

  res.json({
    configured: hasResend || hasSmtp,
    provider,
    fromAddress: isAdmin && (hasResend || hasSmtp) ? effectiveFrom : null,
    requiresPasscode: true,
    authMode: getOutreachAuthMode(),
    authenticated: isAdmin,
  });
});

app.post("/api/email/check-domain", requireOutreachAdmin, async (req, res) => {
  try {
    const rawDomain = String(req.body?.domain || "").trim().toLowerCase();
    const cleanDomain = rawDomain
      .replace(/^https?:\/\//, "")
      .replace(/^.*@/, "")
      .split("/")[0]
      .replace(/[^a-z0-9.-]/g, "");

    if (!cleanDomain || !cleanDomain.includes(".")) {
      return res.status(400).json({ error: "Please provide a valid sending domain (e.g. aigenesis.tech)." });
    }

    let mxRecords: dns.MxRecord[] = [];
    let rootTxtRecords: string[] = [];
    let dmarcTxtRecords: string[] = [];
    const dkimHits: { selector: string; record: string }[] = [];

    try {
      mxRecords = await dns.promises.resolveMx(cleanDomain);
    } catch {
      mxRecords = [];
    }

    try {
      const rawTxt = await dns.promises.resolveTxt(cleanDomain);
      rootTxtRecords = rawTxt.map((chunks) => chunks.join(""));
    } catch {
      rootTxtRecords = [];
    }

    try {
      const rawDmarc = await dns.promises.resolveTxt(`_dmarc.${cleanDomain}`);
      dmarcTxtRecords = rawDmarc.map((chunks) => chunks.join(""));
    } catch {
      dmarcTxtRecords = [];
    }

    const commonSelectors = ["google", "resend", "selector1", "selector2", "k1", "default", "mail"];
    await Promise.all(
      commonSelectors.map(async (selector) => {
        try {
          const rec = await dns.promises.resolveTxt(`${selector}._domainkey.${cleanDomain}`);
          const joined = rec.map((c) => c.join("")).join(" ");
          if (joined.toLowerCase().includes("v=dkim1") || joined.toLowerCase().includes("p=")) {
            dkimHits.push({ selector, record: joined.slice(0, 140) });
          }
        } catch {
          // Selector not present
        }
      })
    );

    const spfRecord = rootTxtRecords.find((r) => r.toLowerCase().startsWith("v=spf1")) || null;
    const dmarcRecord = dmarcTxtRecords.find((r) => r.toLowerCase().startsWith("v=dmarc1")) || null;

    let dmarcPolicy: string = "none";
    if (dmarcRecord) {
      const match = dmarcRecord.match(/p=([a-zA-Z]+)/i);
      dmarcPolicy = match ? match[1].toLowerCase() : "none";
    }

    const score =
      (mxRecords.length > 0 ? 20 : 0) +
      (spfRecord ? 30 : 0) +
      (dkimHits.length > 0 ? 25 : 0) +
      (dmarcRecord ? (dmarcPolicy === "quarantine" || dmarcPolicy === "reject" ? 25 : 15) : 0);

    res.json({
      domain: cleanDomain,
      score,
      mx: { found: mxRecords.length > 0, count: mxRecords.length, primary: mxRecords[0]?.exchange || null },
      spf: { found: Boolean(spfRecord), record: spfRecord },
      dmarc: { found: Boolean(dmarcRecord), policy: dmarcPolicy, record: dmarcRecord },
      dkim: { found: dkimHits.length > 0, selectors: dkimHits },
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "DNS verification failed." });
  }
});

app.post("/api/email/send", requireOutreachAdmin, async (req, res) => {
  try {
    const { to, subject, body, replyTo } = req.body || {};
    const recipient = String(to || "").trim();
    const cleanSubject = String(subject || "").trim();
    const cleanBody = String(body || "").trim();

    if (!recipient || !recipient.includes("@")) {
      return res.status(400).json({ error: "Valid recipient email address is required." });
    }
    if (!cleanSubject || !cleanBody) {
      return res.status(400).json({ error: "Subject and plain-text body are required." });
    }

    const configuredFrom = resolveConfiguredFromAddress();
    const fromAddress =
      configuredFrom && configuredFrom.includes("@")
        ? configuredFrom
        : "info@aigenesis.tech";

    const resendApiKey = process.env.RESEND_API_KEY || process.env.resend_api_key;

    // Option 1: Resend API (Plain-text 1:1 mode — no promotional HTML wrapper)
    if (resendApiKey) {
      const resendResp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [recipient],
          subject: cleanSubject,
          text: cleanBody,
          ...(replyTo ? { reply_to: String(replyTo).trim() } : {}),
        }),
      });

      const resendData = await resendResp.json();
      if (!resendResp.ok) {
        return res.status(resendResp.status).json({
          error: resendData?.message || "Resend API rejected email dispatch.",
        });
      }

      return res.json({
        sent: true,
        provider: "resend",
        messageId: resendData?.id || `resend-${Date.now()}`,
        from: fromAddress,
        to: recipient,
      });
    }

    // Option 2: Standard SMTP via Nodemailer (Google Workspace / Microsoft 365 / Postmark)
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });

      const info = await transporter.sendMail({
        from: fromAddress,
        to: recipient,
        ...(replyTo ? { replyTo: String(replyTo).trim() } : {}),
        subject: cleanSubject,
        text: cleanBody,
      });

      return res.json({
        sent: true,
        provider: "smtp",
        messageId: info.messageId,
        from: fromAddress,
        to: recipient,
      });
    }

    // Option 3: No server-side mail secret configured — return honest draft-only notice
    return res.status(200).json({
      sent: false,
      draftOnly: true,
      message:
        "No RESEND_API_KEY or SMTP credentials are configured on the server yet. Use 'Open in Mail App' or download the .eml file to send directly from your personal inbox.",
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to dispatch email." });
  }
});

app.get("/api/email/status/:id", requireOutreachAdmin, async (req, res) => {
  try {
    const emailId = String(req.params.id || "").trim();
    const resendApiKey = process.env.RESEND_API_KEY || process.env.resend_api_key;
    if (!resendApiKey) {
      return res.status(400).json({ error: "RESEND_API_KEY is not configured." });
    }
    if (!emailId) {
      return res.status(400).json({ error: "Email ID is required." });
    }

    const resp = await fetch(`https://api.resend.com/emails/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${resendApiKey}` },
    });
    const data = await resp.json();
    if (!resp.ok) {
      return res.status(resp.status).json({ error: data?.message || "Failed to fetch delivery status." });
    }

    res.json({
      id: data.id,
      from: data.from,
      to: data.to,
      lastEvent: data.last_event || "unknown",
      createdAt: data.created_at || null,
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to fetch email delivery status." });
  }
});

// ==========================================
// COMPLIANCE: GITHUB SCANNER, SBOM CVE CHECK & REVISION AUDIT TRAIL
// ==========================================

function parseGitHubOwnerRepo(rawInput: string): { owner: string; repo: string } | null {
  const cleaned = String(rawInput || "")
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!cleaned) return null;

  let pathPart = cleaned;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.hostname.toLowerCase() !== "github.com") return null;
      pathPart = parsed.pathname.replace(/^\/+/, "");
    } catch {
      return null;
    }
  }

  const parts = pathPart.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts;
  const validSlug = /^[a-zA-Z0-9._-]{1,100}$/;
  if (!validSlug.test(owner) || !validSlug.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  return { owner, repo };
}

app.post("/api/compliance/scan-github", async (req, res) => {
  try {
    const parsedRepo = parseGitHubOwnerRepo(req.body?.repoUrl);
    if (!parsedRepo) {
      return res.status(400).json({
        error: "Enter a valid GitHub repository as owner/repo or https://github.com/owner/repo.",
      });
    }

    const { owner, repo } = parsedRepo;
    const token = typeof req.body?.githubToken === "string" ? req.body.githubToken.trim() : "";

    const ghHeaders: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "AIGENESIS-Safety-Engine",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (token) {
      ghHeaders.Authorization = `Bearer ${token}`;
    }

    const repoResp = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: ghHeaders,
      signal: AbortSignal.timeout(8000),
    });

    if (!repoResp.ok) {
      const errData: any = await repoResp.json().catch(() => ({}));
      return res.status(repoResp.status === 404 ? 404 : 502).json({
        error:
          repoResp.status === 404
            ? `Repository ${owner}/${repo} not found (for private repos, supply a read-only GitHub token).`
            : errData?.message || `GitHub API returned HTTP ${repoResp.status}.`,
      });
    }

    const repoData: any = await repoResp.json();
    const defaultBranch = String(repoData.default_branch || "main");

    // Fetch latest commits & repository tree in parallel
    const [commitsResp, treeResp] = await Promise.all([
      fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(defaultBranch)}&per_page=8`,
        { headers: ghHeaders, signal: AbortSignal.timeout(8000) }
      ),
      fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`,
        { headers: ghHeaders, signal: AbortSignal.timeout(8000) }
      ),
    ]);

    const rawCommits: any[] = commitsResp.ok ? await commitsResp.json() : [];
    const treeData: any = treeResp.ok ? await treeResp.json() : { tree: [] };
    const treeEntries: Array<{ path: string; type: string; size?: number }> = Array.isArray(treeData.tree)
      ? treeData.tree.filter((e: any) => e && e.type === "blob" && typeof e.path === "string")
      : [];

    const commits = Array.isArray(rawCommits)
      ? rawCommits.slice(0, 8).map((c: any) => ({
          sha: String(c.sha || ""),
          shortSha: String(c.sha || "").slice(0, 10),
          message: String(c.commit?.message || "").split("\n")[0].slice(0, 140),
          author: String(c.commit?.author?.name || c.author?.login || "unknown"),
          date: String(c.commit?.author?.date || ""),
          url: String(c.html_url || ""),
        }))
      : [];

    const workflowFiles = treeEntries
      .map((e) => e.path)
      .filter((p) => /^\.github\/workflows\/.+\.(yml|yaml)$/i.test(p))
      .slice(0, 10);

    const manifestPaths = treeEntries
      .filter((e) => (e.size ?? 0) < 250_000)
      .map((e) => e.path)
      .filter((p) => /(^|\/)(package\.xml|package\.json|requirements\.txt|Cargo\.toml)$/i.test(p))
      .sort((a, b) => a.split("/").length - b.split("/").length)
      .slice(0, 4);

    const robotConfigPaths = treeEntries
      .filter((e) => (e.size ?? 0) < 250_000)
      .map((e) => e.path)
      .filter((p) => /\.(urdf|xacro)$/i.test(p) || /(safety|control|nav2|limits).*\.(ya?ml)$/i.test(p))
      .sort((a, b) => a.split("/").length - b.split("/").length)
      .slice(0, 3);

    const fetchGitHubFileContent = async (filePath: string): Promise<{ fileName: string; content: string } | null> => {
      try {
        const encodedSegments = filePath.split("/").map((s) => encodeURIComponent(s)).join("/");
        const r = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedSegments}?ref=${encodeURIComponent(defaultBranch)}`,
          { headers: ghHeaders, signal: AbortSignal.timeout(6000) }
        );
        if (!r.ok) return null;
        const json: any = await r.json();
        if (json?.encoding === "base64" && typeof json?.content === "string") {
          const decoded = Buffer.from(json.content.replace(/\n/g, ""), "base64").toString("utf-8");
          return { fileName: filePath, content: decoded.slice(0, 250_000) };
        }
        return null;
      } catch {
        return null;
      }
    };

    const [manifestsRaw, configsRaw] = await Promise.all([
      Promise.all(manifestPaths.map(fetchGitHubFileContent)),
      Promise.all(robotConfigPaths.map(fetchGitHubFileContent)),
    ]);

    res.json({
      repo: `${owner}/${repo}`,
      htmlUrl: String(repoData.html_url || `https://github.com/${owner}/${repo}`),
      defaultBranch,
      visibility: repoData.private ? "private" : "public",
      primaryLanguage: repoData.language || "Mixed",
      license: repoData.license?.spdx_id || "Unspecified",
      totalFilesIndexed: treeEntries.length,
      commits,
      workflowFiles,
      manifests: manifestsRaw.filter(Boolean),
      configFiles: configsRaw.filter(Boolean),
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to scan GitHub repository." });
  }
});

app.post("/api/compliance/check-sbom", async (req, res) => {
  try {
    const rawList = Array.isArray(req.body?.components) ? req.body.components : [];
    if (rawList.length === 0) {
      return res.status(400).json({ error: "No SBOM components supplied for vulnerability check." });
    }

    const capped = rawList.slice(0, 100);
    const ecosystemMap: Record<string, string> = {
      npm: "npm",
      pypi: "PyPI",
      cargo: "crates.io",
    };

    const queries: Array<{ idx: number; key: string; payload: any }> = [];
    capped.forEach((c: any, idx: number) => {
      const name = String(c?.name || "").trim();
      const version = String(c?.version || "").trim();
      const eco = ecosystemMap[String(c?.ecosystem || "").toLowerCase()];
      if (!name || !eco || !version || version === "unspecified" || /ros2/i.test(version) || /[*x]/i.test(version)) {
        return;
      }
      queries.push({
        idx,
        key: `${c.ecosystem}:${name.toLowerCase()}`,
        payload: {
          version,
          package: { name, ecosystem: eco },
        },
      });
    });

    const vulnerabilitiesByKey: Record<string, string[]> = {};
    if (queries.length > 0) {
      const osvResp = await fetch("https://api.osv.dev/v1/querybatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queries: queries.map((q) => q.payload) }),
        signal: AbortSignal.timeout(8000),
      });

      if (osvResp.ok) {
        const osvData: any = await osvResp.json();
        const results: any[] = Array.isArray(osvData?.results) ? osvData.results : [];
        results.forEach((r, i) => {
          const vulns = Array.isArray(r?.vulns) ? r.vulns : [];
          if (vulns.length > 0 && queries[i]) {
            vulnerabilitiesByKey[queries[i].key] = vulns
              .map((v: any) => String(v.id || ""))
              .filter(Boolean)
              .slice(0, 10);
          }
        });
      }
    }

    const totalVulnerabilities = Object.values(vulnerabilitiesByKey).reduce((s, arr) => s + arr.length, 0);
    res.json({
      queriedCount: queries.length,
      totalVulnerabilities,
      vulnerabilitiesByKey,
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to query OSV vulnerability feed." });
  }
});

app.get("/api/dossier/revisions", (_req, res) => {
  res.json({
    revisions: DossierRevisionDatabase.list(30),
  });
});

app.post("/api/dossier/revisions", (req, res) => {
  try {
    const allowedStandards = new Set(["ISO_10218", "ISO_3691_4", "FDA_21CFR820", "STANAG_4586", "EU_2023_1230"]);
    const standardId = String(req.body?.standardId || "");
    if (!allowedStandards.has(standardId)) {
      return res.status(400).json({ error: "Invalid regulatory standardId." });
    }

    const revisionLabel = String(req.body?.revisionLabel || "").trim().slice(0, 40);
    const organization = String(req.body?.organization || "").trim().slice(0, 140);
    const robotModel = String(req.body?.robotModel || "").trim().slice(0, 140);
    const gitCommitSha = String(req.body?.gitCommitSha || "manual").trim().slice(0, 64);

    if (!revisionLabel || !organization || !robotModel) {
      return res.status(400).json({ error: "revisionLabel, organization, and robotModel are required." });
    }

    const rawParams = req.body?.params || {};
    const record = DossierRevisionDatabase.create({
      revisionLabel,
      standardId,
      standardName: String(req.body?.standardName || standardId).slice(0, 140),
      organization,
      robotModel,
      gitCommitSha,
      changeSummary: String(req.body?.changeSummary || "Automated safety baseline snapshot").trim().slice(0, 300),
      readinessScore: Math.min(100, Math.max(0, Number(req.body?.readinessScore || 0))),
      failingClausesCount: Math.max(0, Number(req.body?.failingClausesCount || 0)),
      unmitigatedHazardsCount: Math.max(0, Number(req.body?.unmitigatedHazardsCount || 0)),
      params: {
        maxForceN: Number(rawParams.maxForceN || 0),
        maxVelocityMs: Number(rawParams.maxVelocityMs || 0),
        stoppingDistanceMm: Number(rawParams.stoppingDistanceMm || 0),
        controlFreqHz: Number(rawParams.controlFreqHz || 0),
        jitterMs: Number(rawParams.jitterMs || 0),
        simToRealDeltaPct: Number(rawParams.simToRealDeltaPct || 0),
      },
      achievedPl: req.body?.achievedPl ? String(req.body.achievedPl).slice(0, 16) : null,
      sbomSummary: req.body?.sbomSummary
        ? {
            componentCount: Number(req.body.sbomSummary.componentCount || 0),
            vulnerabilityCount: Number(req.body.sbomSummary.vulnerabilityCount || 0),
            sbomSha256: String(req.body.sbomSummary.sbomSha256 || "").slice(0, 80),
          }
        : null,
      githubRepo: req.body?.githubRepo ? String(req.body.githubRepo).slice(0, 140) : null,
    });

    res.status(201).json({ revision: record });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to save dossier revision." });
  }
});

app.post("/api/dossier/revisions/:id/sign", (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    const role = String(req.body?.role || "") as SignOffRole;
    if (!["Author", "QA Reviewer", "Safety Approver"].includes(role)) {
      return res.status(400).json({ error: "Role must be Author, QA Reviewer, or Safety Approver." });
    }

    const signerName = String(req.body?.signerName || "").trim().slice(0, 120);
    const signerEmail = String(req.body?.signerEmail || "").trim().slice(0, 140);
    const meaning = String(req.body?.meaning || "I verify this regulatory snapshot is accurate.").trim().slice(0, 200);

    if (!signerName || !signerEmail || !signerEmail.includes("@")) {
      return res.status(400).json({ error: "Valid signerName and signerEmail are required for electronic sign-off." });
    }

    const result = DossierRevisionDatabase.addSignOff(id, role, signerName, signerEmail, meaning);
    if (result.error) {
      return res.status(result.statusCode || 400).json({ error: result.error });
    }

    res.json({ revision: result.record });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Failed to record electronic sign-off." });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production" && !process.env.VERCEL) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Embodied OS Server] running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
