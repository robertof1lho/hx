import { expect, test } from "bun:test";
// paridade: reference/tests/test_tui_app.py (fiação — só confirma que react+ink resolvem)
import { Text } from "ink";
import { render } from "ink-testing-library";

test("react + ink resolvem e renderizam texto num .tsx", () => {
  const { lastFrame, unmount } = render(<Text>oi ink</Text>);
  expect(lastFrame()).toContain("oi ink");
  unmount();
});
