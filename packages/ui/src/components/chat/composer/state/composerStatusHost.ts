import React from 'react';

/**
 * Tells the chat column whether its composer shows the working status itself
 * (ComposerModelBadge), so the column does not float a second one above it.
 */
export const ComposerStatusHostContext = React.createContext<(hosted: boolean) => void>(() => undefined);
