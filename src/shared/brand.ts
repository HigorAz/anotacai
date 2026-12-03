// The name, in one place. Files that cannot import this (package.json, electron-builder.yml, the helper's
// Package.swift, the Raycast links) are held to it by tests/unit/brand.test.ts.

/** What a person reads. */
export const BRAND_NAME = 'Anotaçaí';
/** In links, markers, identifiers, binaries and anything a shell or a registry reads. */
export const BRAND_SLUG = 'anotacai';
/**
 * The app's own files and its data folder. No accent: Electron finds its helper apps by this name and does not
 * start under an accented one (measured on 2026-11-26), and the data folder must never follow a change of
 * the name people read.
 */
export const BRAND_FILE = 'Anotacai';
