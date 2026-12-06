// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bot } from 'lucide-react';
import { ViewHeader } from '../src/web/components/ViewHeader.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const filtersButton = () =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.startsWith('Filters'))!;

describe('ViewHeader', () => {
  it('renders the title as a heading with its meta and actions', () => {
    act(() => root.render(
      <ViewHeader icon={Bot} title="Agents" titleId="agents-title" meta="3 agents">
        <button type="button">Register agent</button>
      </ViewHeader>,
    ));
    const heading = container.querySelector('h2#agents-title');
    expect(heading?.textContent).toBe('Agents');
    expect(container.querySelector('.muster-view-meta')?.textContent).toBe('3 agents');
    expect(container.textContent).toContain('Register agent');
    expect(filtersButton()).toBeUndefined();
  });

  it('keeps filters folded away until the Filters button opens them', () => {
    act(() => root.render(
      <ViewHeader icon={Bot} title="Agents" filters={{ activeCount: 0, content: <label>Status<select /></label> }} />,
    ));
    const button = filtersButton();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.muster-filter-bar')).toBeNull();

    act(() => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const bar = container.querySelector('.muster-filter-bar')!;
    expect(bar.getAttribute('id')).toBe(button.getAttribute('aria-controls'));
    expect(bar.textContent).toContain('Status');
    // Nothing to reset while every filter is at its default.
    expect(bar.textContent).not.toContain('Reset filters');

    act(() => button.click());
    expect(container.querySelector('.muster-filter-bar')).toBeNull();
  });

  it('counts active filters on the button and offers a reset', () => {
    const onReset = vi.fn();
    act(() => root.render(
      <ViewHeader icon={Bot} title="Agents" filters={{ activeCount: 2, onReset, content: <span>filters</span> }} />,
    ));
    const button = filtersButton();
    expect(button.querySelector('.muster-count-badge')?.textContent).toBe('2 active');
    act(() => button.click());
    const reset = Array.from(container.querySelectorAll('button')).find((candidate) => candidate.textContent === 'Reset filters')!;
    act(() => reset.click());
    expect(onReset).toHaveBeenCalledOnce();
  });
});
