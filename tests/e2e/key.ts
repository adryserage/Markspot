// Entrée et Échap ferment l'iframe du commentaire. Relâchée au même instant, la touche part vers une
// iframe détruite et Chrome ne répond jamais à CDP : l'essai se bloque. On la tient comme une personne.
export const KEY = { delay: 100 };
