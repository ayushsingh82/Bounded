/** A payment travelling along a wire, over and over. */
function Coin({ path, color, begin }: { path: string; color: string; begin: string }) {
  return (
    <circle className="coin" r={5} fill={color} opacity={0}>
      <animateMotion path={path} dur="3s" begin={begin} repeatCount="indefinite" />
      <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.85;1" dur="3s" begin={begin} repeatCount="indefinite" />
    </circle>
  );
}

function Label({ x, y, title, sub, color = "#eef5f1", subColor = "#93a69b" }: { x: number; y: number; title: string; sub: string; color?: string; subColor?: string }) {
  return (
    <>
      <text x={x} y={y} textAnchor="middle" fontWeight={700} fontSize={16} fill={color}>{title}</text>
      <text x={x} y={y + 20} textAnchor="middle" fontSize={12} fill={subColor}>{sub}</text>
    </>
  );
}

const RULES = ["Allowlist", "Daily cap", "Expiry", "Pause"];

const IN = "M240 84V138";
const PAID = "M180 262V312H120V346";
const REFUSED = "M300 262V312H360V346";

/** Agent asks, the vault checks, only allowed payments leave. */
export function FlowArt() {
  return (
    <svg className="flow" viewBox="0 0 480 440" aria-label="An AI agent asks the vault to pay. The contract checks the allowlist, daily cap, expiry and pause switch. Allowed payments go through, others are refused.">
      <path className="wire" d={IN} fill="none" stroke="#55e39b" strokeWidth={2} />
      <path className="wire" d={PAID} fill="none" stroke="#55e39b" strokeWidth={2} />
      <path className="wire" d={REFUSED} fill="none" stroke="#ff7a6e" strokeWidth={2} />
      <Coin path={IN} color="#55e39b" begin="0s" />
      <Coin path={PAID} color="#55e39b" begin="1s" />
      <Coin path={REFUSED} color="#ff7a6e" begin="2.5s" />

      <rect x={140} y={12} width={200} height={72} fill="#18231e" stroke="#3b5246" strokeDasharray="4 4" />
      <Label x={240} y={44} title="AI agent" sub="Pay 4 ADA" />

      <rect x={40} y={138} width={400} height={124} fill="#067a46" />
      <text x={240} y={176} textAnchor="middle" fontWeight={700} fontSize={18} fill="#fff">Bounded vault</text>
      {RULES.map((rule, i) => (
        <g key={rule}>
          <rect x={56 + i * 94} y={200} width={86} height={40} fill="#05663a" />
          <text x={99 + i * 94} y={225} textAnchor="middle" fontSize={12} fontWeight={600} fill="#d6f2e3">{rule}</text>
        </g>
      ))}

      <rect x={40} y={346} width={160} height={78} fill="#11251a" stroke="#55e39b" strokeDasharray="4 4" />
      <Label x={120} y={380} title="✓ Paid" sub="inside the rules" color="#55e39b" />
      <rect x={280} y={346} width={160} height={78} fill="#2a1917" stroke="#ff7a6e" strokeDasharray="4 4" />
      <Label x={360} y={380} title="✕ Refused" sub="outside the rules" color="#ff8d82" subColor="#c99a95" />
    </svg>
  );
}
