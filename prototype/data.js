// Demo wedding generator: realistic households, sides, seniors, accessibility, meals and relationships.
(function (root) {
  const FIRST = ['Aarav','Vivaan','Aditya','Arjun','Rohan','Kabir','Ishaan','Rahul','Amit','Rajesh','Suresh','Vikram','Nikhil','Karan','Siddharth','Pranav','Ananya','Diya','Priya','Kavya','Meera','Isha','Neha','Pooja','Riya','Sneha','Aditi','Tanvi','Shreya','Nisha','Lata','Sunita','Kamala','Asha','Usha','Gopal','Hari','Mohan','Ramesh','Dinesh'];
  const LAST = ['Sharma','Mehta','Patil','Kulkarni','Deshpande','Joshi','Iyer','Reddy','Gupta','Verma','Agarwal','Nair','Rao','Bhat','Pawar','Shinde','Jain','Kapoor','Malhotra','Chopra'];
  const MEALS = ['Vegetarian','Vegetarian','Vegetarian','Non-veg','Non-veg','Jain','Vegan'];

  function generate(n, seed) {
    const r = (root.SitraSolver || require('./solver')).rng(seed || 42);
    const pick = a => a[Math.floor(r() * a.length)];
    const guests = [], relationships = [];
    let gid = 0, hid = 0;
    const add = (o) => { const g = Object.assign({ id: 'G' + String(++gid).padStart(3, '0'), rsvp: 'accepted', age: 'adult', wheelchair: false, noiseSensitive: false, meal: pick(MEALS) }, o); guests.push(g); return g; };

    // Scripted story guests so the demo has real conflicts.
    const h1 = 'H' + (++hid), h2 = 'H' + (++hid), h3 = 'H' + (++hid), h4 = 'H' + (++hid), h5 = 'H' + (++hid);
    const dad = add({ name: 'Mr. Anil Mehta', household: h1, side: 'bride' });
    const mom = add({ name: 'Mrs. Kiran Mehta', household: h2, side: 'bride' });
    const step = add({ name: 'Mr. Deepak Rao', household: h2, side: 'bride' });
    const gp1 = add({ name: 'Dada Shankar Mehta', household: h3, side: 'bride', age: 'senior', wheelchair: true, meal: 'Jain' });
    const gp2 = add({ name: 'Dadi Savitri Mehta', household: h3, side: 'bride', age: 'senior', meal: 'Jain', noiseSensitive: true });
    const rajesh = add({ name: 'Uncle Rajesh Patil', household: h4, side: 'groom' });
    const amit = add({ name: 'Amit Patil', household: h5, side: 'groom' });
    relationships.push({ a: dad.id, b: mom.id, type: 'conflict', note: 'Divorced parents' });
    relationships.push({ a: dad.id, b: step.id, type: 'conflict', note: 'Step-family tension' });
    relationships.push({ a: rajesh.id, b: amit.id, type: 'conflict', note: 'Family feud' });
    relationships.push({ a: gp1.id, b: dad.id, type: 'prefer', weight: 6 });
    relationships.push({ a: gp1.id, b: mom.id, type: 'prefer', weight: 6 });

    while (guests.length < n) {
      const h = 'H' + (++hid), last = pick(LAST), side = r() < 0.5 ? 'bride' : 'groom';
      const roll = r(), size = roll < 0.3 ? 1 : roll < 0.6 ? 2 : roll < 0.85 ? 3 : 4;
      for (let k = 0; k < size && guests.length < n; k++) {
        const senior = r() < 0.1, child = !senior && k >= 2 && r() < 0.6;
        add({ name: `${pick(FIRST)} ${last}${child ? ' (child)' : ''}`, household: h, side,
          age: senior ? 'senior' : child ? 'child' : 'adult',
          wheelchair: senior && r() < 0.25, noiseSensitive: senior && r() < 0.4,
          meal: child ? 'Child meal' : pick(MEALS) });
      }
    }
    // Friend groups between solo guests and households.
    for (let k = 0; k < Math.floor(n / 8); k++) {
      const a = pick(guests), b = pick(guests);
      if (a.household !== b.household) relationships.push({ a: a.id, b: b.id, type: 'prefer', weight: 4 + Math.floor(r() * 4) });
    }
    // A few more conflicts among ordinary guests.
    for (let k = 0; k < Math.floor(n / 50); k++) {
      const a = pick(guests), b = pick(guests);
      if (a.household !== b.household) relationships.push({ a: a.id, b: b.id, type: 'conflict', note: 'Organizer note' });
    }
    return { guests, relationships, tables: makeTables(Math.ceil(n * 1.15 / 10)) };
  }

  function makeTables(count) {
    const tables = [], cols = Math.min(8, Math.ceil(Math.sqrt(count * 2)));
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / cols), col = i % cols;
      tables.push({ id: 'T' + (i + 1), name: 'Table ' + (i + 1), capacity: 10, active: true,
        x: 80 + col * 110, y: 150 + row * 105, stageDist: row,
        accessible: col === 0 || col === cols - 1 || row === 0,
        speakerNear: col === cols - 1 && row <= 1 });
    }
    return tables;
  }

  const api = { generate, makeTables };
  if (typeof module !== 'undefined') module.exports = api; else root.SitraData = api;
})(this);
