# The can

```interactive title="Litres"
@html
<p><output id="litres">1</output> litres</p><button>More</button>
@css
p { font-size: 20px }
@script
document.querySelector('button').onclick = () => { litres.textContent = Number(litres.textContent) + 1; };
@fallback
Each press adds one litre.
```

The can holds ten.
