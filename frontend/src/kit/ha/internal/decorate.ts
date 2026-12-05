// From ha-integration-kit (do not edit, `mise run kit:update` replaces frontend/src/kit/).
/**
 * Applies decorators the way TypeScript does with experimentalDecorators (its __decorate), so
 * Home Assistant's decorated classes behave as they do there: last decorator first, and for a
 * method or accessor its descriptor goes in and what the decorators return is defined.
 */
export function decorate(
  decorators: ((...args: any[]) => any)[],
  target: object,
  key: string,
  method = false,
): void {
  let result: PropertyDescriptor | undefined = method
    ? Object.getOwnPropertyDescriptor(target, key)
    : undefined;
  for (let i = decorators.length - 1; i >= 0; i--) {
    result = decorators[i](target, key, result) || result;
  }
  if (result) Object.defineProperty(target, key, result);
}
