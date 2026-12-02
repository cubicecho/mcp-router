import { createContext, useContext } from 'react';

/** Whether whoever is signed in may manage servers. True outside the app frame, such as a story of one card. */
const CanManageContext = createContext(true);

/** Says, for everything inside it, whether whoever is signed in may manage servers. */
export const CanManageProvider = CanManageContext.Provider;

/**
 * Reads whether whoever is signed in may manage servers, workspaces, registries and settings: an admin.
 *
 * @returns False hides what the server would refuse. It is a convenience: the server decides.
 */
export function useCanManage(): boolean {
  return useContext(CanManageContext);
}
