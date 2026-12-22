import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { Fragment, createElement, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { lazyView } from "./lazyView.ts";

/** As much of a DOM as React needs to put text in an element, since node has none. */
class FakeElement {
  nodeType = 1;
  tagName = "DIV";
  namespaceURI = "http://www.w3.org/1999/xhtml";
  ownerDocument: unknown = fakeDocument;
  textContent = "";
  children: FakeElement[] = [];
  addEventListener() {}
  appendChild(child: FakeElement) {
    this.children.push(child);
  }
}
const fakeDocument = { nodeType: 9, addEventListener() {}, createElement: () => new FakeElement(), defaultView: { HTMLIFrameElement: class {} } };
Object.assign(globalThis, { window: {} });

/** Lets React finish what it has scheduled, effects included: here it does one task per turn of the event loop. */
async function settle() {
  for (let i = 0; i < 10; i++) await turn();
}

/** Puts `node` on screen as the page does; returns the texts on it at the time of each call. */
function mount(node: ReactNode) {
  const container = new FakeElement();
  createRoot(container as unknown as Element).render(node);
  return () => container.children.map((child) => child.textContent);
}

/** A lazy view whose code arrives once `arrive` is called. */
function gated() {
  let arrive = () => {};
  const code = new Promise<void>((done) => (arrive = done));
  const View = lazyView(async () => {
    await code;
    return () => createElement("b", null, "tool");
  });
  return { View, arrive };
}

test("a lazy view draws nothing until its code has loaded, then its view in the same render", async () => {
  let loads = 0;
  const View = lazyView(async () => {
    loads++;
    return () => createElement("b", null, "tool");
  });
  assert.equal(renderToString(createElement(View)), "");
  await Promise.all([View.preload(), View.preload()]);
  await View.preload();
  assert.equal(loads, 1);
  assert.equal(renderToString(createElement(View)), "<b>tool</b>");
});

test("a view on screen before its code loads it and draws itself as it arrives", async () => {
  const { View, arrive } = gated();
  const texts = mount(createElement(View));
  await settle();
  assert.deepEqual(texts(), []);
  arrive();
  await settle();
  assert.deepEqual(texts(), ["tool"]);
});

test("a view whose code arrives between its empty frame and its effect draws itself too", async () => {
  const { View, arrive } = gated();
  void View.preload();
  // Runs as the empty view goes on screen; React leaves the view's own effect to a later task, and the code lands before it.
  const Arrives = () => (useLayoutEffect(arrive, []), null);
  const texts = mount(createElement(Fragment, null, createElement(View), createElement(Arrives)));
  await settle();
  assert.deepEqual(texts(), ["tool"]);
});

test("a failed load rejects and is tried again", async () => {
  let loads = 0;
  const View = lazyView(async () => {
    if (loads++ === 0) throw new Error("offline");
    return () => createElement("i", null, "back");
  });
  await assert.rejects(View.preload(), /offline/);
  await View.preload();
  assert.equal(loads, 2);
  assert.equal(renderToString(createElement(View)), "<i>back</i>");
});
