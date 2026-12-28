import { ViewportPortal } from "@xyflow/react"
import { useId, type CSSProperties, type ReactElement } from "react"
import { svgPath } from "../../motion/geometry.js"
import type { MotionFrame, RingTone } from "../../motion/frame.js"
import type { MotionScene } from "../../motion/scene.js"
import type { TokenStyle } from "../../model/types.js"

const ringColors: Record<RingTone, string> = {
  path: "37, 99, 235",
  disruption: "234, 88, 12",
  success: "22, 163, 74",
  failure: "234, 88, 12",
  neutral: "82, 82, 91",
}
const burstDots = 10

function trailColor(disruption: boolean, faded: boolean): string {
  if (disruption) return faded ? "#FDBA74" : "#EA580C"

  return faded ? "#BFDBFE" : "#2563EB"
}

/** Tokens, trails and arrival effects drawn in flow coordinates, panning and zooming with the graph. */
export function MotionLayer({
  frame,
  scene,
  tokenStyle,
}: {
  readonly frame: MotionFrame
  readonly scene: MotionScene
  readonly tokenStyle: TokenStyle
}): ReactElement {
  const id = useId().replaceAll(":", "")
  const arrow = (color: string) => `url(#${id}-${color.slice(1)})`
  const arrowColors = ["#2563EB", "#EA580C", "#BFDBFE", "#FDBA74"]

  return (
    <ViewportPortal>
      <svg className="rx-motion-trails" aria-hidden="true">
        <defs>
          {arrowColors.map((color) => (
            <marker
              key={color}
              id={`${id}-${color.slice(1)}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={color} />
            </marker>
          ))}
        </defs>
        {frame.trails.map((trail) => {
          const color = trailColor(trail.disruption, trail.faded)

          return (
            <path
              key={trail.key}
              d={svgPath(trail.points)}
              fill="none"
              stroke={color}
              strokeWidth={trail.live ? 3 : trail.faded ? 2 : 2.5}
              strokeLinejoin="round"
              style={
                trail.live
                  ? { filter: `drop-shadow(0 0 4px ${color})` }
                  : undefined
              }
              {...(trail.arrow ? { markerEnd: arrow(color) } : {})}
            />
          )
        })}
      </svg>
      <div className="rx-motion-fx" aria-hidden="true">
        {frame.rings.map((ring) => {
          const box = scene.box(ring.node)

          return box ? (
            <span
              key={ring.key}
              className="rx-motion-ring"
              style={{
                left: box.x - ring.grow,
                top: box.y - ring.grow,
                width: box.width + 2 * ring.grow,
                height: box.height + 2 * ring.grow,
                borderRadius: 10 + ring.grow,
                borderColor: `rgba(${ringColors[ring.tone]}, ${ring.opacity.toFixed(2)})`,
              }}
            />
          ) : null
        })}
        {frame.bursts.flatMap((burst) => {
          const box = scene.box(burst.node)

          if (!box) return []
          const centerX = box.x + box.width / 2
          const centerY = box.y + box.height / 2

          return Array.from({ length: burstDots }, (_, dot) => {
            const angle = (dot / burstDots) * Math.PI * 2

            return (
              <span
                key={`${burst.key}-${dot}`}
                className="rx-motion-burst"
                style={{
                  left: centerX + Math.cos(angle) * burst.radius * 1.4 - 3,
                  top: centerY + Math.sin(angle) * burst.radius * 0.8 - 3,
                  background: `rgb(${ringColors[burst.tone]})`,
                  opacity: burst.opacity,
                }}
              />
            )
          })
        })}
        {frame.dwells.map((dwell) => {
          const box = scene.box(dwell.node)

          if (!box) return null

          return dwell.kind === "service" ? (
            <span key={dwell.key}>
              <span
                className="rx-motion-spinner"
                style={{
                  left: box.x + box.width - 22,
                  top: box.y + 9,
                  transform: `rotate(${dwell.spin}deg)`,
                }}
              />
              <span
                className="rx-motion-progress"
                style={{
                  left: box.x,
                  top: box.y + box.height - 3,
                  width: Math.round(box.width * dwell.progress),
                }}
              />
            </span>
          ) : (
            <span
              key={dwell.key}
              className="rx-motion-timer"
              style={
                {
                  left: box.x + box.width - 16,
                  top: box.y - 14,
                  "--rx-timer-angle": `${Math.round(dwell.progress * 360)}deg`,
                } as CSSProperties
              }
            >
              <span>{dwell.label}</span>
            </span>
          )
        })}
        {frame.loops.map((loop) => {
          const box = scene.box(loop.node)

          return box ? (
            <span
              key={loop.key}
              className="rx-motion-loop"
              style={{
                left: box.x + box.width + 8,
                top: box.y - 8,
                opacity: loop.progress,
                transform: `translateY(${((1 - loop.progress) * 6).toFixed(1)}px)`,
              }}
            >
              ↺ loop · may repeat
            </span>
          ) : null
        })}
        {frame.tokens.map((token) => {
          const color = token.disruption ? "#EA580C" : "#2563EB"
          const glow = token.disruption ? "234, 88, 12" : "37, 99, 235"
          const size = tokenStyle === "chip" ? 10 : 14

          return (
            <span key={token.key}>
              {tokenStyle === "comet" &&
                token.tail.map((point, index) => {
                  const dotSize = Math.max(3, 10 - index)

                  return (
                    <span
                      key={index}
                      className="rx-motion-tail"
                      style={{
                        left: point.x - dotSize / 2,
                        top: point.y - dotSize / 2,
                        width: dotSize,
                        height: dotSize,
                        background: color,
                        opacity: 0.5 - index * 0.055,
                      }}
                    />
                  )
                })}
              <span
                className="rx-motion-token"
                style={{
                  left: token.at.x - size / 2,
                  top: token.at.y - size / 2,
                  width: size,
                  height: size,
                  background: color,
                  boxShadow: `0 0 0 3px rgba(${glow}, 0.25), 0 0 16px rgba(${glow}, 0.7)`,
                }}
              />
              {tokenStyle === "chip" && (
                <span
                  className="rx-motion-chip"
                  style={{
                    left: token.at.x + 10,
                    top: token.at.y - 30,
                    background: color,
                  }}
                >
                  {token.label}
                </span>
              )}
            </span>
          )
        })}
      </div>
    </ViewportPortal>
  )
}
