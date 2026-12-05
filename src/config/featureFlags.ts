/**
 * Central Feature Flags for AIGENESIS.SAFETY
 *
 * - `SHOW_EVIDENCE_LABS`: Surfaces ONLY the 4 verification physics labs that
 *   directly generate compliance evidence for safety dossiers (Fault Injection,
 *   Twin Trust Calibration, URDF Kinematics & Limits, and Singularity/Envelope Check).
 * - `SHOW_MULTI_PHYSICS_TOOLS`: Keep `false` while positioning solely as
 *   AIGENESIS.SAFETY. Toggle to `true` later to restore Planetary Command Ops,
 *   the full 18-tool Multi-Physics Engine dropdown, the 1 kHz showcase section,
 *   and the 7-step legacy onboarding tour. All routes remain intact in `App.tsx`.
 */
export const FEATURE_FLAGS = {
  SHOW_EVIDENCE_LABS: true,
  SHOW_MULTI_PHYSICS_TOOLS: false,
} as const;
