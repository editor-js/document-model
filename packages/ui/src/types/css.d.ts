declare module '*.pcss' {
  const content: { [className: string]: string };

  export default content;
}

/**
 * Style entries of @codexteam/ui are plain CSS without type declarations
 */
declare module '@codexteam/ui/styles*' {}
