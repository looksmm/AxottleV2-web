import { useId } from "react";

// The same character carries a different object in each workspace. The drawing
// is local to the panel, so changing sections never fetches an image.
export type Motif =
  | "home"
  | "folder"
  | "globe"
  | "screen"
  | "shop"
  | "server"
  | "network"
  | "key"
  | "box"
  | "people"
  | "pulse"
  | "shield"
  | "settings"
  | "book"
  | "mail"
  | "wallet"
  | "paint";

const ink = "#2b1928",
  cream = "#fff4e5",
  mint = "#8ae0ce",
  plum = "#613557",
  violet = "#cfadf6";

function ObjectArt({ type }: { type: Motif }) {
  switch (type) {
    case "server":
    case "box":
      return (
        <g>
          <path d="M-36 4 -24 -8H23L36 4Z" fill={cream} />
          {[0, 20].map((y) => (
            <g key={y} transform={`translate(0 ${y})`}>
              <rect x="-37" y="3" width="74" height="20" rx="5" fill={y ? "#b898df" : violet} />
              <rect x="-37" y="3" width="69" height="15" rx="5" fill={y ? violet : "#edd8fc"} stroke="none" />
              <path d="M-28 9h20m-20 5h11" fill="none" strokeWidth="1.7" />
              <circle cx="21" cy="12" r="4" fill={mint} />
              <circle cx="10" cy="12" r="2" fill={plum} />
            </g>
          ))}
          {type === "box" && (
            <g fill={cream}>
              <path d="M-35 2 -6 9 35 1V36L0 46 -35 36Z" fill="#ffd2a3" />
              <path d="M-35 2 0 11V46L-35 36Z" />
              <path d="M0 11 8 21 41 11 35 1Z" />
              <path d="M0 11 -7 21 -41 11 -35 2Z" />
              <path d="M10 31 25 27" />
            </g>
          )}
        </g>
      );
    case "folder":
    case "wallet":
    case "book":
      return (
        <g>
          <path d="M-36 29V-4Q-36 -9 -30 -9H-10L-2 -2H30Q36 -2 36 4V36Z" fill="#ffb365" />
          <rect x="-30" y="-1" width="60" height="34" fill={cream} rx="3" transform="rotate(-5)" />
          <rect
            x="-37"
            y="6"
            width="74"
            height="37"
            rx="6"
            fill={type === "wallet" ? "#b990ed" : "#ffd58a"}
          />
          <path d="M-30 11h34" stroke="#fff1d2" strokeWidth="3" />
          {type === "wallet" ? (
            <g>
              <rect x="14" y="17" width="26" height="15" rx="5" fill={violet} />
              <circle cx="22" cy="24" r="2.7" fill={cream} />
            </g>
          ) : type === "book" ? (
            <g fill={cream}>
              <path d="M-34 -2Q-17 -5 0 2Q14 -5 34 -2V37Q18 34 0 42Q-17 35 -34 37Z" />
              <path d="M0 2V40M-26 8l17 3m-17 6 14 2m20 -7 16 -3m-16 11 16 -3" fill="none" />
            </g>
          ) : (
            <path d="M-9 23h18m-18 6H2" stroke={plum} />
          )}
        </g>
      );
    case "shop":
    case "home":
      return (
        <g>
          <rect x="-32" y="6" width="64" height="37" rx="3" fill={cream} />
          <path d="M-23 42V20H-7V42M1 22H23V34H1Z" fill={mint} />
          <path d="M6 31l6 -6m1 6 6 -6" stroke="white" fill="none" />
          {type === "shop" ? (
            <g>
              {[-2, -1, 0, 1, 2].map((n) => (
                <path
                  key={n}
                  d={`M${n * 12 - 6} -7h12L${n * 15 + 7.5} 8a7.5 7.5 0 0 1 -15 0Z`}
                  fill={n % 2 ? cream : "#ff7999"}
                />
              ))}
            </g>
          ) : (
            <path d="M-39 6 0 -18 39 6 34 13 0 -7 -34 13Z" fill="#ff8598" />
          )}
        </g>
      );
    case "globe":
      return (
        <g>
          <circle cy="13" r="32" fill={mint} />
          <ellipse cy="13" rx="15" ry="32" fill="none" />
          <path d="M-32 13h64M-26 -5Q0 3 26 -5M-26 31Q0 22 26 31" fill="none" strokeWidth="1.5" />
          <path d="M9 5C-13 -19 11 -31 19 -21C25 -14 17 -4 9 5" fill="#ff819d" />
          <circle cx="9" cy="-14" r="4" fill={cream} />
        </g>
      );
    case "shield":
      return (
        <g>
          <path d="M0 -16Q17 -7 32 -5Q35 33 0 47Q-35 33 -32 -5Q-16 -7 0 -16Z" fill={mint} />
          <path d="M0 -9Q11 -2 26 0Q25 27 0 40Z" fill="#51bdb6" stroke="none" />
          <path d="M-14 13 -4 24 16 3" fill="none" stroke={cream} strokeWidth="7" />
        </g>
      );
    case "key":
      return (
        <g transform="rotate(-20 0 12)">
          <path d="M-1 6H35V22H27V31H17V22H-1a21 21 0 1 1 0 -16Z" fill="#ffc365" />
          <circle cx="-24" cy="14" r="6" fill={cream} />
          <path d="M2 12H30" stroke={cream} strokeWidth="3" />
        </g>
      );
    case "mail":
      return (
        <g>
          <rect x="-34" y="-6" width="68" height="46" rx="5" fill="#94d5ff" />
          <path d="M-31 37 0 12 31 37" fill="none" />
          <path d="M-33 -4 0 23 33 -4" fill="#e1f4ff" />
          <path d="M0 31C-22 18 -5 10 0 18C7 9 20 20 0 31Z" fill="#ff7295" />
        </g>
      );
    case "paint":
      return (
        <g>
          <path
            d="M10 41C7 31 11 27 23 27C45 28 40 0 21 -9C-10 -25 -47 -3 -34 27C-28 43 -2 53 10 41Z"
            fill={cream}
          />
          {["#fd839c", "#ffd47a", mint, violet].map((color, i) => (
            <circle key={color} fill={color} cx={[-20, -23, -10, 8][i]} cy={[24, 6, -3, -3][i]} r="6" />
          ))}
          <path d="M11 33 32 -9 38 -4 18 37Z" fill="#db966b" />
          <path d="M31 -7Q25 -19 41 -24Q44 -9 37 -4Z" fill={plum} />
        </g>
      );
    default:
      return (
        <g>
          <rect x="-37" y="-6" width="74" height="46" rx="5" fill="#4a2d4d" />
          <rect x="-31" y="0" width="62" height="33" rx="2" fill={type === "pulse" ? "#32253d" : "#fff7eb"} />
          <path d="M-42 38H42L37 45H-37Z" fill={violet} />
          {type === "pulse" ? (
            <path d="M-25 18h10l6 -11 9 21 7 -16 5 6h13" stroke={mint} strokeWidth="3.3" fill="none" />
          ) : type === "network" ? (
            <g>
              <path d="M0 9v8h-18v6m18 -6h18v6" strokeWidth="2.5" fill="none" />
              <rect x="-6" y="4" width="12" height="8" rx="2" fill={mint} />
              {[-18, 18].map((x) => (
                <circle key={x} cx={x} cy="23" r="5" fill={violet} />
              ))}
            </g>
          ) : type === "settings" ? (
            <g>
              {[8, 17, 26].map((y, i) => (
                <g key={y}>
                  <path d={`M-20 ${y}h40`} />
                  <circle cx={[-10, 9, -2][i]} cy={y} r="4" fill={i === 1 ? mint : violet} />
                </g>
              ))}
            </g>
          ) : type === "people" ? (
            <g>
              {[-14, 12].map((x) => (
                <g key={x} fill={x > 0 ? violet : mint}>
                  <circle cx={x} cy="10" r="6" />
                  <path d={`M${x - 10} 27a10 10 0 0 1 20 0Z`} />
                </g>
              ))}
            </g>
          ) : (
            <g>
              <path d="M-22 8h44v8h-44Z" fill={violet} />
              <path d="M-21 22h13m-13 5H8" />
            </g>
          )}
        </g>
      );
  }
}

export function SectionArt({ type }: { type: Motif }) {
  const id = useId().replace(/:/g, "");
  const skin = "url(#" + id + "-skin)";
  const smile = ["home", "shop", "people", "mail", "paint"].includes(type);
  const tilt = type === "server" || type === "shield" ? 0 : smile ? -7 : 6;
  return (
    <svg viewBox="0 -6 220 176" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id + "-skin"} x1="0" x2="0.35" y1="0" y2="1">
          <stop stopColor="#ffb8cb" />
          <stop offset="0.75" stopColor="#ff91b0" />
          <stop offset="1" stopColor="#fc7395" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="151" rx="80" ry="6" fill="#5a284b" opacity=".1" />
      <g stroke={ink} strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round">
        <path d="M109 125C53 142 44 111 33 94C27 96 24 104 24 113C19 147 51 157 93 146" fill={skin} />
        <path d="M32 100Q37 131 68 134" stroke="#d04a78" />
        <path d="M35 119l2 3m6 5 2 2m7 4 2 1" stroke="#ed5d87" strokeWidth="3" />
        <path d="M86 82Q64 103 63 130C64 160 147 159 149 130Q151 101 129 82Z" fill={cream} />
        <path d="M74 98L82 89L98 108H118L134 88L143 97L136 126L145 141L72 144Z" fill={plum} />
        <path
          d="M77 128C59 124 55 145 68 152Q87 162 95 138M140 129C159 123 166 144 151 153Q134 158 126 142"
          fill={skin}
        />
        <g transform={`rotate(${tilt} 108 61)`}>
          {[1, -1].map((side) => (
            <g key={side} transform={`translate(108 59) scale(${side} 1)`}>
              {[-35, 0, 30].map((deg, i) => (
                <g key={deg} transform={`translate(34 ${i * 13 - 13}) rotate(${deg})`}>
                  <path
                    d="M0 -5Q9 -16 12 -9Q19 -21 22 -12Q32 -21 30 -11Q52 -22 44 -8Q54 -6 43 -1Q50 5 34 6Q40 13 24 10Q23 16 11 10L0 6Z"
                    fill={skin}
                  />
                  <path d="M3 2Q24 1 39 -8" stroke="#ffd0db" strokeWidth="2" />
                </g>
              ))}
            </g>
          ))}
          <path
            d="M58 62C58 31 81 18 108 18C139 18 159 36 159 62C159 86 137 98 108 98C80 98 58 86 58 62Z"
            fill={skin}
          />
          <path d="M75 41Q80 34 90 31" stroke="#ffd3dc" strokeWidth="4" />
          {[1, -1].map((side) => (
            <g key={side} transform={`translate(111 65) scale(${side} 1)`}>
              <ellipse cx="27" cy="11" rx="7" ry="3" fill="#ed5e89" stroke="none" />
              {smile && side > 0 ? (
                <path d="M14 2Q21 -6 27 1" strokeWidth="3" />
              ) : (
                <g>
                  <ellipse cx="21" cy="0" rx="6.3" ry="7.5" fill="#1e1222" />
                  <circle cx="19" cy="-2.6" r="2.8" fill="#fff" stroke="none" />
                </g>
              )}
              {!smile && <path d="M15 -13l6 -2" />}
            </g>
          ))}
          <path d="M103 76Q111 84 120 76" strokeWidth="2.5" />
        </g>
        <g transform="translate(113 107)">
          <ObjectArt type={type} />
        </g>
        <path d="M68 111C60 121 71 135 83 126Q88 122 83 120Q88 114 82 114Q83 108 76 109Z" fill={skin} />
        <path
          d="M151 109C161 113 157 132 144 128Q138 126 141 122Q135 118 140 116Q136 110 145 108Z"
          fill={skin}
        />
        <path d="M76 118l7 2m64 -2 -6 4" stroke="#cc5479" strokeWidth="1.5" />
        <path
          d="M19 54l3 7 6 3 -6 2 -3 8 -3 -8 -6 -2 6 -3ZM187 13l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2Z"
          fill="#ffd579"
          strokeWidth="1.5"
        />
      </g>
    </svg>
  );
}
