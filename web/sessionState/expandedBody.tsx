import { createContext, type ReactNode, useContext } from 'react';

import type { Draft } from '../api';
import type { Expanded } from './reviewFocus';

// What shows under the expanded draft (#80, #81): its code or the map around its file. The
// session screen provides it, as the drafts list's cards can't import the code or the diagram.
export type ExpandedBody = (draft: Draft, show: Expanded['show']) => ReactNode;

const Body = createContext<ExpandedBody>(() => null);
export const ExpandedBodyProvider = Body.Provider;
export const useExpandedBody = (): ExpandedBody => useContext(Body);
