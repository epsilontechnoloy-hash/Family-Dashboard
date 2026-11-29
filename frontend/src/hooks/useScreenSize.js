import { useState, useEffect } from 'react';

// Four device tiers, because one threshold can't describe both a TV on the
// wall and a phone in the hand:
//   mobile  < 768   single column, icon-only nav
//   tablet  768–1199
//   desktop 1200–1599
//   large   >= 1600 / xl >= 2200   shell scales up so it doesn't read as a
//                                  laptop layout floating in a big screen
// isShort is orthogonal: it tracks viewport height, which is what actually
// breaks the 10-item nav on landscape phones and short laptop windows.
function getScreenSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    isMobile: width < 768,
    isTablet: width >= 768 && width < 1200,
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
