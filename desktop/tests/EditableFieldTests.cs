using NimbleWrite.Desktop.Core;
using Xunit;

namespace NimbleWrite.Desktop.Tests;

/// <summary>
/// The rows are what Edge reports through UI Automation for each kind of control (probed 2026-12-14). -1 stands for
/// "no ValuePattern".
/// </summary>
public class EditableFieldTests
{
    const int None = -1, Editable = 0, ReadOnly = 1;

    static string? Refusal(int type, int value, bool hasText, bool textEditable) =>
        EditableField.Refusal(type, value == None ? null : value == ReadOnly, hasText, () => textEditable);

    [Theory]
    [InlineData(EditableField.Edit, Editable, true, true)] // input, textarea, role=textbox
    [InlineData(EditableField.Edit, Editable, false, false)] // classic Win32/WinForms box: value only
    [InlineData(EditableField.Document, None, true, true)] // document editors
    [InlineData(EditableField.ComboBox, Editable, true, true)] // search box with suggestions
    [InlineData(EditableField.Group, None, true, true)] // contenteditable, such as a mail compose body
    public void TextBoxesAreChecked(int type, int value, bool hasText, bool textEditable) =>
        Assert.Null(Refusal(type, value, hasText, textEditable));

    [Theory]
    [InlineData(EditableField.CheckBox, Editable, false, false)] // the sender icon in a mail list
    [InlineData(EditableField.RadioButton, Editable, false, false)]
    [InlineData(EditableField.Button, None, false, false)]
    [InlineData(EditableField.Button, Editable, false, false)]
    [InlineData(EditableField.Slider, Editable, false, false)]
    [InlineData(EditableField.ComboBox, Editable, false, false)] // drop-down list
    [InlineData(EditableField.ListItem, Editable, false, false)]
    [InlineData(EditableField.List, Editable, false, false)]
    [InlineData(EditableField.TreeItem, Editable, false, false)]
    [InlineData(EditableField.DataItem, Editable, false, false)]
    [InlineData(EditableField.DataGrid, Editable, false, false)]
    [InlineData(EditableField.Hyperlink, ReadOnly, false, false)]
    [InlineData(EditableField.Group, None, false, false)] // focusable block that isn't editable
    [InlineData(EditableField.Group, None, true, false)]
    [InlineData(EditableField.Edit, ReadOnly, true, false)] // readonly input
    [InlineData(EditableField.Document, ReadOnly, true, false)] // a web page or an opened email
    [InlineData(EditableField.Document, None, true, false)]
    public void OtherControlsAreLeftAlone(int type, int value, bool hasText, bool textEditable) =>
        Assert.NotNull(Refusal(type, value, hasText, textEditable));
}
