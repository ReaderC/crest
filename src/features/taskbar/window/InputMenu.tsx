import { useEffect, useLayoutEffect, useState } from "react";
import { lang, t } from "../../../i18n";
import { taskbar, type InputChoice } from "../../../platform/services";
import { inputName } from "../widgets";
import { ROWS, Row } from "./BarMenu";

/**
 * The input language button's menu: the keyboard layouts and input methods Windows has on, read once as it opens (input.rs
 * `taskbar_inputs`), the one in use checked. A row closes the menu, and the app in front gets the keyboard back and types with it;
 * one that cannot be asked, as an app run as administrator, says so above the button.
 */
export function InputMenu({ close, fail }: { close: () => void; fail: (text: string) => void }) {
  const [list, setList] = useState<InputChoice[] | null>(null);
  useEffect(() => {
    let live = true;
    taskbar.inputs().then(
      (l) => live && setList(l),
      () => live && setList([]),
    );
    return () => {
      live = false;
    };
  }, []);
  // The rows come after BarMenu's focus on opening found only the disabled reading row, as in RecentMenu.
  useLayoutEffect(() => {
    if (list?.length) document.querySelector<HTMLElement>(`[role=menu]:not([inert]) ${ROWS}`)?.focus({ preventScroll: true });
  }, [list]);
  if (!list?.length) return <Row label={list ? t("Das hat nicht geklappt") : t("Wird gelesen …")} disabled onClick={() => {}} />;
  return list.map((choice) => (
    <Row
      key={choice.id}
      label={inputName(choice, lang())}
      checked={choice.active}
      onClick={() => {
        close();
        void taskbar.setInput(choice.id).catch(() => fail(t("Das hat nicht geklappt")));
      }}
    />
  ));
}
