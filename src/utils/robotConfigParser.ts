import { RobotTelemetryParams } from '../data/regulatoryData';

export interface ParsedUrdfJoint {
  name: string;
  type: string;
  effortLimitNm?: number;
  velocityLimitRadS?: number;
}

export interface RobotConfigParseResult {
  robotName: string | null;
  formatDetected: 'urdf_xml' | 'ros2_yaml' | 'json' | 'key_value';
  joints: ParsedUrdfJoint[];
  totalMassKg: number | null;
  parsedParams: RobotTelemetryParams;
  matchedKeys: string[];
  notes: string[];
}

/**
 * Safely parses URDF/Xacro XML, ROS 2 YAML, or JSON safety configuration bundles
 * into normalized RobotTelemetryParams for clause-by-clause regulatory evaluation.
 */
export function parseRobotConfigFiles(
  files: Array<{ name: string; content: string }>,
  fallback: RobotTelemetryParams
): RobotConfigParseResult {
  let nextParams: RobotTelemetryParams = { ...fallback };
  const matchedKeys = new Set<string>();
  const joints: ParsedUrdfJoint[] = [];
  const notes: string[] = [];
  let robotName: string | null = null;
  let totalMassKg = 0;
  let massCount = 0;
  let formatDetected: RobotConfigParseResult['formatDetected'] = 'key_value';

  for (const file of files) {
    const trimmed = file.content.trim();
    if (!trimmed) continue;

    // Guard against excessively large config files (>2 MB)
    if (trimmed.length > 2_000_000) {
      notes.push(`Skipped ${file.name}: exceeds 2 MB safety parser ceiling.`);
      continue;
    }

    const lowerName = file.name.toLowerCase();
    const looksLikeXml =
      lowerName.endsWith('.urdf') ||
      lowerName.endsWith('.xacro') ||
      lowerName.endsWith('.xml') ||
      trimmed.startsWith('<');

    if (looksLikeXml && typeof DOMParser !== 'undefined') {
      try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(trimmed, 'application/xml');
        const parserErr = doc.querySelector('parsererror');
        if (!parserErr) {
          formatDetected = 'urdf_xml';
          const robotEl = doc.querySelector('robot');
          if (robotEl?.getAttribute('name')) {
            robotName = robotEl.getAttribute('name');
          }

          // Extract xacro properties if present (e.g. <xacro:property name="max_vel" value="1.2"/>)
          const xacroProps = new Map<string, number>();
          const allEls = doc.getElementsByTagName('*');
          for (let i = 0; i < allEls.length; i++) {
            const el = allEls[i];
            if (el.tagName.toLowerCase().includes('property')) {
              const pName = el.getAttribute('name');
              const pVal = el.getAttribute('value');
              if (pName && pVal) {
                const n = parseFloat(pVal);
                if (Number.isFinite(n)) xacroProps.set(pName, n);
              }
            }
          }

          const resolveAttrNum = (raw: string | null): number | undefined => {
            if (!raw) return undefined;
            const cleaned = raw.trim();
            if (cleaned.startsWith('${') && cleaned.endsWith('}')) {
              const key = cleaned.slice(2, -1).trim();
              if (xacroProps.has(key)) return xacroProps.get(key);
            }
            const parsed = parseFloat(cleaned);
            return Number.isFinite(parsed) ? parsed : undefined;
          };

          // Extract joint effort & velocity limits
          const jointEls = doc.getElementsByTagName('joint');
          let maxJointEffort = 0;
          let maxJointVel = 0;

          for (let i = 0; i < jointEls.length; i++) {
            const j = jointEls[i];
            const jName = j.getAttribute('name') || `joint_${i + 1}`;
            const jType = j.getAttribute('type') || 'unknown';
            const limitEl = j.getElementsByTagName('limit')[0];
            const effort = resolveAttrNum(limitEl?.getAttribute('effort') ?? null);
            const velocity = resolveAttrNum(limitEl?.getAttribute('velocity') ?? null);

            if (effort !== undefined && effort > maxJointEffort) maxJointEffort = effort;
            if (velocity !== undefined && velocity > maxJointVel) maxJointVel = velocity;

            if (jType !== 'fixed' || effort !== undefined || velocity !== undefined) {
              joints.push({
                name: jName,
                type: jType,
                effortLimitNm: effort,
                velocityLimitRadS: velocity,
              });
            }
          }

          // Extract inertial link masses
          const massEls = doc.getElementsByTagName('mass');
          for (let i = 0; i < massEls.length; i++) {
            const mVal = resolveAttrNum(massEls[i].getAttribute('value'));
            if (mVal !== undefined && mVal > 0) {
              totalMassKg += mVal;
              massCount += 1;
            }
          }

          if (maxJointEffort > 0) {
            // Map peak joint effort (Nm) to conservative 0.65m lever-arm end-effector clamp if no explicit force key exists
            const estimatedForceN = Number((maxJointEffort * 1.35).toFixed(1));
            nextParams.maxForceN = estimatedForceN;
            matchedKeys.add('urdf_joint_effort');
            notes.push(`Derived peak force ~${estimatedForceN} N from URDF max joint effort (${maxJointEffort} Nm).`);
          }

          if (maxJointVel > 0) {
            // Map rad/s assuming nominal 0.45m collaborative link radius (capped realistically)
            const estimatedTcpMs = Number(Math.min(12, maxJointVel * 0.45).toFixed(2));
            nextParams.maxVelocityMs = estimatedTcpMs;
            matchedKeys.add('urdf_joint_velocity');
            notes.push(`Derived TCP envelope ${estimatedTcpMs} m/s from URDF max joint velocity (${maxJointVel} rad/s).`);
          }

          if (joints.length > 0) {
            notes.push(`Parsed ${joints.length} kinematic joint(s) from ${file.name}.`);
          }
          continue;
        }
      } catch {
        notes.push(`XML parser fallback used for ${file.name}.`);
      }
    }

    // Try JSON structured config
    if (lowerName.endsWith('.json') || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object') {
          formatDetected = 'json';
          const flatNum = (keys: string[]): number | null => {
            for (const k of keys) {
              const v = obj[k];
              if (typeof v === 'number' && Number.isFinite(v)) return v;
            }
            return null;
          };
          if (typeof obj.robot_model === 'string') robotName = obj.robot_model;
          if (typeof obj.robotModel === 'string') robotName = obj.robotModel;

          const f = flatNum(['max_force_n', 'maxForceN']);
          if (f !== null) {
            nextParams.maxForceN = f;
            matchedKeys.add('max_force_n');
          }
          const v = flatNum(['max_tcp_velocity_ms', 'maxVelocityMs', 'max_vel_x']);
          if (v !== null) {
            nextParams.maxVelocityMs = v;
            matchedKeys.add('max_tcp_velocity_ms');
          }
          const s = flatNum(['stopping_distance_mm', 'stoppingDistanceMm']);
          if (s !== null) {
            nextParams.stoppingDistanceMm = s;
            matchedKeys.add('stopping_distance_mm');
          }
          const hz = flatNum(['control_rate_hz', 'controlFreqHz', 'update_rate']);
          if (hz !== null) {
            nextParams.controlFreqHz = hz;
            matchedKeys.add('control_rate_hz');
          }
          const j = flatNum(['loop_jitter_ms', 'jitterMs']);
          if (j !== null) {
            nextParams.jitterMs = j;
            matchedKeys.add('loop_jitter_ms');
          }
          notes.push(`Parsed structured JSON config from ${file.name}.`);
          continue;
        }
      } catch {
        // Fall through to YAML / key-value parser
      }
    }

    // ROS 2 YAML & key-value text parsing
    if (lowerName.endsWith('.yaml') || lowerName.endsWith('.yml') || trimmed.includes(':')) {
      formatDetected = formatDetected === 'urdf_xml' ? 'urdf_xml' : 'ros2_yaml';
    }

    const robotModelMatch = trimmed.match(/^(?:robot_model|platform_profile|robot_name)\s*[:=]\s*["']?([a-zA-Z0-9_.-]+)/im);
    if (robotModelMatch?.[1]) {
      robotName = robotModelMatch[1];
    }

    const extractNum = (patterns: RegExp[]): number | null => {
      for (const regex of patterns) {
        const match = trimmed.match(regex);
        if (match?.[1]) {
          const val = parseFloat(match[1]);
          if (Number.isFinite(val)) return val;
        }
      }
      return null;
    };

    const force = extractNum([
      /max_force_n\s*[:=]\s*([0-9.]+)/i,
      /contact_force_limit\s*[:=]\s*([0-9.]+)/i,
      /effort\s*[:=]\s*"?([0-9.]+)/i,
    ]);
    if (force !== null) {
      nextParams.maxForceN = force;
      matchedKeys.add('max_force_n');
    }

    const vel = extractNum([
      /max_tcp_velocity_ms\s*[:=]\s*([0-9.]+)/i,
      /max_vel_x\s*[:=]\s*([0-9.]+)/i,
      /max_linear_speed\s*[:=]\s*([0-9.]+)/i,
      /velocity\s*[:=]\s*"?([0-9.]+)/i,
    ]);
    if (vel !== null) {
      nextParams.maxVelocityMs = vel;
      matchedKeys.add('max_tcp_velocity_ms');
    }

    const stop = extractNum([
      /stopping_distance_mm\s*[:=]\s*([0-9.]+)/i,
      /protective_field_mm\s*[:=]\s*([0-9.]+)/i,
    ]);
    if (stop !== null) {
      nextParams.stoppingDistanceMm = stop;
      matchedKeys.add('stopping_distance_mm');
    }

    const freq = extractNum([
      /control_rate_hz\s*[:=]\s*([0-9.]+)/i,
      /control_freq_hz\s*[:=]\s*([0-9.]+)/i,
      /update_rate\s*[:=]\s*([0-9.]+)/i,
    ]);
    if (freq !== null) {
      nextParams.controlFreqHz = freq;
      matchedKeys.add('control_rate_hz');
    }

    const jitter = extractNum([
      /loop_jitter_ms\s*[:=]\s*([0-9.]+)/i,
      /cycle_jitter_ms\s*[:=]\s*([0-9.]+)/i,
    ]);
    if (jitter !== null) {
      nextParams.jitterMs = jitter;
      matchedKeys.add('loop_jitter_ms');
    }

    const s2r = extractNum([/sim2real_error_pct\s*[:=]\s*([0-9.]+)/i]);
    if (s2r !== null) {
      nextParams.simToRealDeltaPct = s2r;
      matchedKeys.add('sim2real_error_pct');
    }

    const detj = extractNum([/jacobian_det_min\s*[:=]\s*([0-9.]+)/i]);
    if (detj !== null) {
      nextParams.singularityDetJ = detj;
      matchedKeys.add('jacobian_det_min');
    }

    const therm = extractNum([
      /actuator_thermal_limit_c\s*[:=]\s*([0-9.]+)/i,
      /thermal_ceiling_c\s*[:=]\s*([0-9.]+)/i,
    ]);
    if (therm !== null) {
      nextParams.thermalCeilingC = therm;
      matchedKeys.add('actuator_thermal_limit_c');
    }
  }

  return {
    robotName,
    formatDetected,
    joints,
    totalMassKg: massCount > 0 ? Number(totalMassKg.toFixed(2)) : null,
    parsedParams: nextParams,
    matchedKeys: Array.from(matchedKeys),
    notes,
  };
}

export const SAMPLE_URDF_SNIPPET = `<?xml version="1.0"?>
<robot name="ur10e_collaborative_cell">
  <link name="base_link"><inertial><mass value="4.0"/></inertial></link>
  <link name="shoulder_link"><inertial><mass value="7.778"/></inertial></link>
  <link name="upper_arm_link"><inertial><mass value="12.93"/></inertial></link>
  <link name="forearm_link"><inertial><mass value="3.87"/></inertial></link>
  <joint name="shoulder_pan_joint" type="revolute">
    <limit lower="-6.28" upper="6.28" effort="96.0" velocity="0.95"/>
  </joint>
  <joint name="elbow_joint" type="revolute">
    <limit lower="-3.14" upper="3.14" effort="88.0" velocity="0.92"/>
  </joint>
  <joint name="wrist_1_joint" type="revolute">
    <limit lower="-6.28" upper="6.28" effort="54.0" velocity="1.05"/>
  </joint>
</robot>`;
