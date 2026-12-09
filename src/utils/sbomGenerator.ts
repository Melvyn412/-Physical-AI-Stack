import { computeDeterministicHash } from '../data/regulatoryData';

export type DependencyEcosystem = 'ros2' | 'npm' | 'pypi' | 'cargo';

export interface SbomComponent {
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  purl: string;
  sourceFile: string;
  scope: 'required' | 'optional';
  cveCount?: number;
  cveIds?: string[];
}

export interface GeneratedSbomBundle {
  serialNumber: string;
  generatedAt: string;
  format: 'CycloneDX-1.5';
  components: SbomComponent[];
  sourceFiles: string[];
  sbomSha256: string;
  totalVulnerabilities: number;
  cyclonedxJson: string;
}

function osvEcosystem(eco: DependencyEcosystem): string {
  switch (eco) {
    case 'npm':
      return 'npm';
    case 'pypi':
      return 'PyPI';
    case 'cargo':
      return 'crates.io';
    case 'ros2':
    default:
      return 'Ubuntu'; // Fallback ecosystem descriptor; ROS packages are cataloged in CycloneDX PURL
  }
}

function buildPurl(eco: DependencyEcosystem, name: string, version: string): string {
  const cleanName = encodeURIComponent(name.trim());
  const cleanVer = version && version !== 'unspecified' ? `@${encodeURIComponent(version)}` : '';
  switch (eco) {
    case 'npm':
      return `pkg:npm/${cleanName}${cleanVer}`;
    case 'pypi':
      return `pkg:pypi/${cleanName}${cleanVer}`;
    case 'cargo':
      return `pkg:cargo/${cleanName}${cleanVer}`;
    case 'ros2':
    default:
      return `pkg:ros/${cleanName}${cleanVer}`;
  }
}

/**
 * Parses ROS 2 package.xml, Node package.json, Python requirements.txt / pyproject.toml,
 * and Rust Cargo.toml files into a valid CycloneDX 1.5 Software Bill of Materials.
 */
export function generateCycloneDxSbom(
  manifests: Array<{ fileName: string; content: string }>
): GeneratedSbomBundle {
  const componentMap = new Map<string, SbomComponent>();
  const sourceFiles: string[] = [];

  const addComponent = (
    name: string,
    version: string,
    ecosystem: DependencyEcosystem,
    sourceFile: string,
    scope: 'required' | 'optional' = 'required'
  ) => {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 140) return;
    const cleanVersion = (version || 'unspecified').replace(/^[\^~>=<\s]+/, '').trim() || 'unspecified';
    const key = `${ecosystem}:${cleanName.toLowerCase()}`;
    if (!componentMap.has(key)) {
      componentMap.set(key, {
        name: cleanName,
        version: cleanVersion,
        ecosystem,
        purl: buildPurl(ecosystem, cleanName, cleanVersion),
        sourceFile,
        scope,
      });
    }
  };

  for (const manifest of manifests) {
    const lower = manifest.fileName.toLowerCase();
    const text = manifest.content.trim();
    if (!text || text.length > 1_500_000) continue;
    sourceFiles.push(manifest.fileName);

    // 1. ROS 2 package.xml
    if (lower.endsWith('package.xml') && typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(text, 'application/xml');
        if (!doc.querySelector('parsererror')) {
          const depTags = ['depend', 'exec_depend', 'build_depend', 'build_export_depend'];
          for (const tag of depTags) {
            const els = doc.getElementsByTagName(tag);
            for (let i = 0; i < els.length; i++) {
              const el = els[i];
              const pkg = el.textContent?.trim();
              const ver =
                el.getAttribute('version_gte') ||
                el.getAttribute('version_eq') ||
                'ros2-humble';
              if (pkg) addComponent(pkg, ver, 'ros2', manifest.fileName, 'required');
            }
          }
          const testEls = doc.getElementsByTagName('test_depend');
          for (let i = 0; i < testEls.length; i++) {
            const pkg = testEls[i].textContent?.trim();
            if (pkg) addComponent(pkg, 'ros2-humble', 'ros2', manifest.fileName, 'optional');
          }
        }
      } catch {
        // Ignore malformed XML
      }
      continue;
    }

    // 2. Node package.json
    if (lower.endsWith('package.json')) {
      try {
        const pkg = JSON.parse(text);
        if (pkg?.dependencies && typeof pkg.dependencies === 'object') {
          for (const [dep, ver] of Object.entries(pkg.dependencies)) {
            if (typeof ver === 'string') addComponent(dep, ver, 'npm', manifest.fileName, 'required');
          }
        }
        if (pkg?.devDependencies && typeof pkg.devDependencies === 'object') {
          for (const [dep, ver] of Object.entries(pkg.devDependencies)) {
            if (typeof ver === 'string') addComponent(dep, ver, 'npm', manifest.fileName, 'optional');
          }
        }
      } catch {
        // Ignore malformed JSON
      }
      continue;
    }

    // 3. Python requirements.txt
    if (lower.endsWith('requirements.txt') || lower.includes('requirements')) {
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const stripped = line.split('#')[0].trim();
        if (!stripped || stripped.startsWith('-')) continue;
        const match = stripped.match(/^([a-zA-Z0-9._-]+)\s*(?:==|>=|<=|~=|!=)?\s*([a-zA-Z0-9._*+-]+)?/);
        if (match?.[1]) {
          addComponent(match[1], match[2] || 'unspecified', 'pypi', manifest.fileName, 'required');
        }
      }
      continue;
    }

    // 4. Rust Cargo.toml
    if (lower.endsWith('cargo.toml')) {
      let inDeps = false;
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.startsWith('[')) {
          inDeps = /^\[(dependencies|dev-dependencies|build-dependencies)\]$/i.test(line);
          continue;
        }
        if (!inDeps || !line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx > 0) {
          const name = line.slice(0, eqIdx).trim();
          const verMatch = line.slice(eqIdx + 1).match(/["']([^"']+)["']/);
          addComponent(name, verMatch?.[1] || 'unspecified', 'cargo', manifest.fileName, 'required');
        }
      }
    }
  }

  const components = Array.from(componentMap.values());
  const generatedAt = new Date().toISOString();
  const serialSeed = `${generatedAt}|${components.map((c) => c.purl).join('|')}`;
  const sbomSha256 = computeDeterministicHash(serialSeed);

  const cyclonedxObj = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${sbomSha256.slice(0, 8)}-${sbomSha256.slice(8, 12)}-4${sbomSha256.slice(13, 16)}-a${sbomSha256.slice(17, 20)}-${sbomSha256.slice(20, 32)}`,
    version: 1,
    metadata: {
      timestamp: generatedAt,
      tools: [
        {
          vendor: 'AIGENESIS.SAFETY',
          name: 'Robotics SBOM & Regulatory Synthesizer',
          version: '2026.2',
        },
      ],
    },
    components: components.map((c) => ({
      type: 'library',
      name: c.name,
      version: c.version,
      scope: c.scope,
      purl: c.purl,
      properties: [
        { name: 'aigenesis:ecosystem', value: osvEcosystem(c.ecosystem) },
        { name: 'aigenesis:manifest', value: c.sourceFile },
      ],
    })),
  };

  return {
    serialNumber: cyclonedxObj.serialNumber,
    generatedAt,
    format: 'CycloneDX-1.5',
    components,
    sourceFiles,
    sbomSha256,
    totalVulnerabilities: 0,
    cyclonedxJson: JSON.stringify(cyclonedxObj, null, 2),
  };
}

export const SAMPLE_ROS2_PACKAGE_XML = `<?xml version="1.0"?>
<package format="3">
  <name>aigenesis_cobot_safety_controller</name>
  <version>2.4.1</version>
  <description>Deterministic ISO/TS 15066 &amp; Z3 CBF safety controller</description>
  <maintainer email="safety@apexrobotics.example">Safety Team</maintainer>
  <license>Apache-2.0</license>
  <depend>rclcpp</depend>
  <depend>ros2_control</depend>
  <depend>controller_manager</depend>
  <depend>moveit_core</depend>
  <depend>urdf</depend>
  <exec_depend>robot_state_publisher</exec_depend>
  <test_depend>ament_lint_auto</test_depend>
</package>`;

export const SAMPLE_PYTHON_REQUIREMENTS = `# Robotics Control & Formal Verification Dependencies
numpy==1.26.4
scipy==1.13.0
z3-solver==4.13.0.0
pyyaml==6.0.1
cryptography==42.0.5
fastapi==0.110.0`;
