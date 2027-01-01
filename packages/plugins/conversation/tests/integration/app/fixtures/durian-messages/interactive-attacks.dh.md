# What it cannot reach

```interactive title=""><script>alert(1)</script>"
@html
<img src=x onerror="parent.document.title='reached'"><a href="javascript:alert(1)" target="_top">out</a>
@script
try { parent.document.body.textContent = 'reached'; } catch (error) { document.title = String(error); }
try { top.location.href = 'https://example.com/'; } catch (error) { document.title = String(error); }
fetch('https://example.com/').catch(() => {});
```

The page around it stands.
