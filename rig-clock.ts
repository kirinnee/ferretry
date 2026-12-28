const shift = Number(process.env.RIG_SHIFT_MS ?? '0');
const real = Date.now.bind(Date);
Date.now = () => real() + shift;
