import { useState, useEffect } from 'react';

// Width tiers, because one threshold can't describe both a TV on the wall and
// a phone in the hand: mobile < 768 is a single column with an icon-only nav;
// large >= 1600 and xl >= 2200 scale the shell up so it doesn't read as a
// laptop layout floating in a big screen.
//
// isShort is orthogonal: it tracks viewport height, which is what actually
// breaks the 10-item nav on landscape phones and short laptop windows.
// (Pane typography needs no flag of its own — it is authored in rem and
// follows the root scale in index.css.)
function getScreenSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    isMobile: width < 768,
    isShort: height < 620,
    isLarge: width >= 1600,
    isXl: width >= 2200,
  };
}

export function useScreenSize() {
  const [size, setSize] = useState(getScreenSize);

  useEffect(() => {
    function handleResize() {
      setSize(getScreenSize());
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return size;
}
