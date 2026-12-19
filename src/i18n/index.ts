/**
 * Kiswahili / English language switch.
 *
 * Screens are written in English. When Kiswahili is chosen, the text the app
 * shows (labels, buttons, messages, placeholders, tooltips) is swapped for its
 * Kiswahili translation from `sw.ts` as it appears on screen. Switching back
 * restores the English text. Customer data (names, descriptions, notes) is
 * never in the dictionary, so it is left as entered.
 *
 * Printed documents (PDF invoices, receipts, labels, packing lists) and the
 * messages sent to customers are not translated here.
 *
 * Mark any element with `translate="no"` to keep its text as it is.
 */
import { useSyncExternalStore } from 'react'
import { BRAND } from '../config/brand.ts'
import { SW_EXACT, SW_PATTERNS } from './sw.ts'

export type Language = 'en' | 'sw'

const STORAGE_KEY = `${BRAND.storagePrefix}-language`

function readStoredLanguage(): Language {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    if (value === 'sw' || value === 'en') return value
  } catch {
    // Storage blocked: fall back to English.
  }
  return 'en'
}

let language: Language = typeof window === 'undefined' ? 'en' : readStoredLanguage()
const listeners = new Set<() => void>()

export function getLanguage(): Language {
  return language
}

export function setLanguage(next: Language) {
  if (next === language) return
  language = next
  try { localStorage.setItem(STORAGE_KEY, next) } catch {}
  applyLanguage()
  listeners.forEach(listener => listener())
}

export function useLanguage(): Language {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getLanguage,
    getLanguage,
  )
}

// ---------------------------------------------------------------------------
// Dictionary lookup
// ---------------------------------------------------------------------------

const exact = new Map<string, string>(Object.entries(SW_EXACT))

type CompiledPattern = { regex: RegExp; target: string }
const patternsByStart = new Map<string, CompiledPattern[]>()
const patternsAnyStart: CompiledPattern[] = []

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// In a pattern, {} is any text, {n} a number and {s} an optional plural "s".
const PLACEHOLDERS: Record<string, string> = { '{}': '([\\s\\S]*?)', '{n}': '([\\d.,]+)', '{s}': '(s?)' }

for (const [source, target] of SW_PATTERNS) {
  const pieces = source.split(/(\{\}|\{n\}|\{s\})/)
  const regex = new RegExp(`^${pieces.map(piece => PLACEHOLDERS[piece] ?? escapeRegex(piece)).join('')}$`)
  const compiled = { regex, target }
  const start = pieces[0].slice(0, 2)
  if (start.length < 2) patternsAnyStart.push(compiled)
  else {
    const list = patternsByStart.get(start) ?? []
    list.push(compiled)
    patternsByStart.set(start, list)
  }
}

function fillPattern(target: string, values: string[]) {
  // Targets use {1}, {2}… to place values in a different order, or {} in order.
  if (/\{\d\}/.test(target)) return target.replace(/\{(\d)\}/g, (_, index) => values[Number(index) - 1] ?? '')
  let next = 0
  return target.replace(/\{\}/g, () => values[next++] ?? '')
}

function translateCore(text: string): string | undefined {
  const found = exact.get(text)
  if (found !== undefined) return found
  const candidates = [...(patternsByStart.get(text.slice(0, 2)) ?? []), ...patternsAnyStart]
  for (const { regex, target } of candidates) {
    const match = regex.exec(text)
    if (match) {
      // Values inside a pattern may themselves be translatable ("Status: {}").
      const values = match.slice(1).map(value => (value && value.length < text.length ? translateCore(value) : undefined) ?? value)
      return fillPattern(target, values)
    }
  }
  return undefined
}

/** Kiswahili for an English UI string, keeping its surrounding spaces. Unknown text is returned unchanged. */
export function translateToSwahili(text: string): string {
  if (!/[A-Za-z]/.test(text)) return text
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
  const core = match[2].replace(/\s+/g, ' ')
  const translated = translateCore(core)
  return translated === undefined ? text : match[1] + translated + match[3]
}

/** Translate a string for code that cannot go through the screen (window.confirm, window.prompt). */
export function tr(text: string): string {
  return language === 'sw' ? translateToSwahili(text) : text
}

// ---------------------------------------------------------------------------
// On-screen translation
// ---------------------------------------------------------------------------

const TRANSLATED_ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'] as const
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT', 'IFRAME', 'svg'])

type Swap = { en: string; sw: string }
const textSwaps = new WeakMap<Text, Swap>()
const attributeSwaps = new WeakMap<Element, Map<string, Swap>>()

let observer: MutationObserver | null = null

function isSkipped(element: Element | null): boolean {
  for (let node = element; node; node = node.parentElement) {
    if (SKIP_TAGS.has(node.tagName)) return true
    if (node.getAttribute('translate') === 'no' || node.classList.contains('notranslate')) return true
    if ((node as HTMLElement).isContentEditable) return true
  }
  return false
}

function translateTextNode(node: Text) {
  const current = node.nodeValue ?? ''
  const swap = textSwaps.get(node)
  if (swap && current === swap.sw) return
  if (!/[A-Za-z]/.test(current) || isSkipped(node.parentElement)) return
  const translated = translateToSwahili(current)
  if (translated === current) {
    textSwaps.delete(node)
    return
  }
  textSwaps.set(node, { en: current, sw: translated })
  node.nodeValue = translated
}

function translateAttribute(element: Element, name: string) {
  const current = element.getAttribute(name)
  if (!current || !/[A-Za-z]/.test(current)) return
  const swaps = attributeSwaps.get(element)
  const swap = swaps?.get(name)
  if (swap && current === swap.sw) return
  if (isSkipped(element)) return
  const translated = translateToSwahili(current)
  if (translated === current) {
    swaps?.delete(name)
    return
  }
  const map = swaps ?? new Map<string, Swap>()
  if (!swaps) attributeSwaps.set(element, map)
  map.set(name, { en: current, sw: translated })
  element.setAttribute(name, translated)
}

function translateElement(element: Element) {
  for (const name of TRANSLATED_ATTRIBUTES) if (element.hasAttribute(name)) translateAttribute(element, name)
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (isSkipped(root as Element)) return
    translateElement(root as Element)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element
        if (SKIP_TAGS.has(element.tagName) || element.getAttribute('translate') === 'no' || element.classList.contains('notranslate')) return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text)
    else translateElement(node as Element)
  }
}

function handleMutations(records: MutationRecord[]) {
  for (const record of records) {
    if (record.type === 'characterData') translateTextNode(record.target as Text)
    else if (record.type === 'attributes' && record.attributeName) translateAttribute(record.target as Element, record.attributeName)
    else record.addedNodes.forEach(translateTree)
  }
}

function startTranslating() {
  if (observer || typeof document === 'undefined') return
  translateTree(document.body)
  observer = new MutationObserver(handleMutations)
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...TRANSLATED_ATTRIBUTES],
  })
}

function stopTranslating() {
  observer?.disconnect()
  observer = null
  if (typeof document === 'undefined') return
  // Put the English text back wherever the translation is still showing.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text
      const swap = textSwaps.get(text)
      if (swap && text.nodeValue === swap.sw) text.nodeValue = swap.en
      textSwaps.delete(text)
    } else {
      const element = node as Element
      const swaps = attributeSwaps.get(element)
      if (!swaps) continue
      for (const [name, swap] of swaps) if (element.getAttribute(name) === swap.sw) element.setAttribute(name, swap.en)
      attributeSwaps.delete(element)
    }
  }
}

function applyLanguage() {
  if (typeof document === 'undefined') return
  document.documentElement.lang = language
  if (language === 'sw') startTranslating()
  else stopTranslating()
}

/** Call once at start-up, after the root element exists. */
export function initLanguage() {
  applyLanguage()
}
