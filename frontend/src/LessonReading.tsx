import { useState } from "react";
import Markdown from "react-markdown";
import type { components } from "./schema";

const markdownElements = ["h2", "h3", "p", "ol", "ul", "li", "code", "pre", "strong", "em", "blockquote"];
type Question = components["schemas"]["SelfTest"];

export function LessonReading({ children, exercise }: { children: string; exercise?: Question | null }) {
  return <>
    <Markdown skipHtml allowedElements={markdownElements} unwrapDisallowed>{children}</Markdown>
    {exercise && <SelfTest exercise={exercise} />}
  </>;
}

function SelfTest({ exercise }: { exercise: Question }) {
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState("");
  return <section className="self-test" aria-label="本章自测">
    <h2>本章自测</h2>
    <div className="self-test-text">{exercise.prompt}</div>
    <label>我的作答<textarea rows={3} value={attempt} onChange={(event) => setAttempt(event.target.value)} /></label>
    <button aria-expanded={visible} onClick={() => setVisible(!visible)}>
      {visible ? "收起参考答案" : "查看参考答案"}
    </button>
    {visible && <div aria-label="答案与依据" role="region">
      <h3>参考答案</h3><div className="self-test-text">{exercise.answer}</div>
      <h3>判断依据</h3><div className="self-test-text">{exercise.rationale}</div>
    </div>}
  </section>;
}
